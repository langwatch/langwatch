Feature: AI Gateway — Budgets

  # Four scenarios below are bound to budget.service.unit.test.ts. The
  # remaining @unimplemented scenarios are split between two unbindable
  # categories: (1) gateway data-plane behaviour (HTTP 402 at admission,
  # enforcement bucket-spend reads, monthly window reset), implemented in
  # Go and out of scope for the TS parity check; and (2) UI page-level rendering
  # (budget detail drawer, banners, list columns, audit history) — needs
  # component-test fixtures against the Gateway settings pages. All
  # aspirational pending those harnesses.

  As an admin governing AI spend
  I want to set budgets that scope to organizations, teams, projects, virtual keys, or principals
  So that I can prevent runaway costs and route spending per unit of work

  Budgets are hierarchical. A single request is checked against every budget that
  applies (its org, its team, its project, its virtual key, its principal). Any
  budget in breach blocks the request when its on_breach is "block", or lets it
  through with a warning header when its on_breach is "warn".

  A budget that is close to its limit but not yet in breach warns without
  blocking anything. The threshold is 80% of the limit, the same point at which
  the dashboard banner and the CLI warning appear, so a customer never sees one
  surface warn while another stays quiet. The warning rides on the response as
  "X-LangWatch-Budget-Warning: <scope>:<pct>", one entry per budget over the
  threshold, comma-separated when several apply. It is present on both
  streaming and non-streaming responses, and on responses long enough that the
  gateway has already started sending keep-alive bytes. Budgets that are only
  approaching a hard cap warn too: the request still succeeds, and the header is
  the only notice before the 402 starts.

  Spend is derived from the gateway's own spend commands. Every request
  emits admit and outcome records (priced once at the ingest seam), and the
  debits process manager on the gateway-spend pipeline writes one row per
  applicable budget to gateway_budget_ledger_events in ClickHouse. It is the
  sole writer. An AggregatingMergeTree materialised view
  (gateway_budget_scope_totals) rolls up spend per (scope, scope_id, window,
  period_start, budget_id), which is what enforcement reads. There is no
  debit endpoint: the spend command itself is the debit signal, and a
  request the gateway refused is a record too. Idempotency is guaranteed by
  the ReplacingMergeTree ORDER BY (TenantId, BudgetId, GatewayRequestId).

  The budget belongs in that rollup key because it belongs in the ledger's.
  Several budgets can apply to the same key, and provisioning one usually
  means provisioning two: a hard cap that blocks and a soft cap that warns
  earlier. Each gets its own ledger row for the same request, carrying the
  same cost, so a total that identified a budget's rows by scope alone would
  charge every budget for every sibling's row. Each budget reports and
  enforces on what the requests actually cost, however many budgets share
  its scope.

  Background:
    Given organization "acme" exists with team "platform" and project "gateway-demo"
    And project "gateway-demo" has an active virtual key "prod-key"
    And I have "gatewayBudgets:manage" permission on organization "acme"

  # ============================================================================
  # Budget creation and scoping
  # ============================================================================

  @integration @unimplemented
  Scenario: Create a project-scope monthly budget
    When I open the "AI Gateway → Budgets" section
    And I click "New budget"
    And I enter name "demo-month"
    And I select scope "project" with target "gateway-demo"
    And I select window "month"
    And I enter limit "500" USD
    And I select on_breach "block"
    And I click "Create"
    Then the budget is persisted
    And it appears under project "gateway-demo" with reset date set to the next month-start

  @integration @unimplemented
  Scenario: Budget scopes supported
    When I open the "new budget" drawer
    Then the scope field offers: org, team, project, virtual_key, principal
    And the window field offers: minute, hour, day, week, month, total
    And the on_breach field offers: block, warn

  # ============================================================================
  # Enforcement — pre-request gate
  # ============================================================================

  @integration
  Scenario: Hard-block budget returns 402 when spent >= limit
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "block"
    And 99.50 USD of spend has been attributed to this project this month
    When a gateway request is estimated to cost $2
    Then the gateway rejects the request with 402
    And the error envelope is { error: { type: "budget_exceeded", code: "budget.project.exceeded", ... } }
    And no upstream provider is called

  # ----------------------------------------------------------------------------
  # Several budgets on one scope
  # ----------------------------------------------------------------------------

  @integration
  Scenario: Two budgets on one key each report the request's own cost
    Given virtual key "prod-key" has a daily hard cap and a daily soft cap
    And one request costing $0.001 has been served on that key
    Then the hard cap reports $0.001 spent
    And the soft cap reports $0.001 spent

  @integration
  Scenario: The budget list shows a shared key's budgets undoubled
    Given virtual key "prod-key" has a daily hard cap and a daily soft cap
    And one request costing $0.001 has been served on that key
    When I open the "AI Gateway → Budgets" section
    Then both budgets show $0.001 spent

  @integration
  Scenario: A hard cap sharing a key does not block at half its limit
    Given virtual key "prod-key" has a hard cap of $0.0015 and a soft cap beside it
    And one request costing $0.001 has been served on that key
    When a gateway request is estimated to cost $0.0001
    Then the gateway admits the request
    And no budget is reported as breached

  @integration
  Scenario: A third budget on a shared key does not inflate the others
    Given virtual key "prod-key" has three daily budgets
    And one request costing $0.001 has been served on that key
    Then each of the three reports $0.001 spent

  @integration
  Scenario: Sibling budgets on different windows total independently
    Given virtual key "prod-key" has a daily budget and a monthly budget
    And two requests costing $0.001 each have been served on that key
    Then the daily budget reports $0.002 spent
    And the monthly budget reports $0.002 spent

  @integration
  Scenario: Manual-window budgets sharing a key each report once
    Given virtual key "prod-key" has two manual-window budgets
    And one request costing $0.001 has been served on that key
    Then each budget reports $0.001 spent

  @integration
  Scenario: Two per-seat templates on one key each see the seat's own spend
    Given virtual key "prod-key" has two per-seat allowances anchored on it
    And one request costing $0.001 has been served for end user "seat-holder@acme.test"
    Then each template reports $0.001 against that seat

  @integration
  Scenario: Soft budget emits warning header but allows the call
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "warn"
    And 95.00 USD of spend has been attributed this month
    When a gateway request is processed
    Then the upstream provider is called
    And the response includes header "X-LangWatch-Budget-Warning: project:95"
    And the response body is the provider's response unchanged

  @integration
  Scenario: Streaming responses carry the warning header too
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "warn"
    And 95.00 USD of spend has been attributed this month
    When a gateway request is processed with streaming enabled
    Then the response includes header "X-LangWatch-Budget-Warning: project:95"
    And the stream is the provider's stream unchanged

  @integration
  Scenario: A hard cap warns on approach before it starts rejecting
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "block"
    And 85.86 USD of spend has been attributed this month
    When a gateway request is processed
    Then the upstream provider is called
    And the response includes header "X-LangWatch-Budget-Warning: project:85"

  @integration
  Scenario: No warning header well under the limit
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "block"
    And 40.00 USD of spend has been attributed this month
    When a gateway request is processed
    Then the response carries no budget warning header

  @integration
  Scenario: A long-running completion still reports the warning
    Given project "gateway-demo" has a monthly budget with limit $100 and on_breach "warn"
    And 95.00 USD of spend has been attributed this month
    When a gateway request takes long enough for the gateway to send keep-alive bytes
    Then the response includes header "X-LangWatch-Budget-Warning: project:95"
    And the gateway request id header is present as well

  @integration
  Scenario: Every applicable budget over the threshold is named
    Given the organization is at 84% of its monthly limit with on_breach "block"
    And the project is at 20% of its daily limit with on_breach "block"
    And virtual key "prod-key" is at 99% of its daily limit with on_breach "warn"
    When a gateway request is processed
    Then the response includes header "X-LangWatch-Budget-Warning: organization:84,virtual_key:99"

  @integration
  Scenario: Most restrictive budget wins when multiple apply
    Given virtual key "prod-key" has limit $10 (block) for today
    And its project has limit $1000 (block) for today
    And its org has limit $100000 (block) for today
    And 9.90 USD has already been spent via "prod-key" today
    When a gateway request is estimated to cost $1
    Then the request is blocked with scope "virtual_key"
    And the error code indicates which scope was exceeded

  @integration
  Scenario: Sum-of-breaches rule — any block-breach blocks
    Given project has limit $10 (warn) for today, 9.99 spent
    And its virtual key has limit $100 (block) for today, 99 spent
    When a gateway request is estimated to cost $2
    Then the request is blocked because vk-block breaches, even though project is only warn

  # ============================================================================
  # Ledger: spend-command debits in ClickHouse
  # ============================================================================

  @integration @unimplemented
  Scenario: A gateway request lands one row per applicable budget in ClickHouse
    Given a gateway request is completed with gateway_request_id "grq_01H..."
    And its confirm command carries the token quantities by class and the resolved model
    And the project has three applicable budgets: org-monthly, team-monthly, project-daily
    When the debits process consumes the admission and the outcome
    Then gateway_budget_ledger_events has three rows keyed by
      (TenantId, BudgetId, GatewayRequestId)
    And each row's AmountUSD equals the price the outcome event carried
    And gateway_budget_scope_totals reflects the increment under the matching PeriodStart

  @integration @unimplemented
  Scenario: Redelivery does not double-count spend (idempotency by gateway_request_id)
    Given a request with gateway_request_id "grq_01H..." has already produced a debit row
    When its commands are redelivered (spool retry, drainer replay, or backfill)
    Then gateway_budget_ledger_events collapses the duplicate via ReplacingMergeTree
    And gateway_budget_scope_totals does NOT double-count the spend

  # The totals add up when a row is stored, so the look at the ledger before an insert is not enough
  # for two senders that look at the same time. The server drops the second insert by its token. A
  # server of one replica keeps no tokens unless its tables say so.
  @integration
  Scenario: Two senders of one debit count its spend once
    Given two senders of the same request's debit that both find no debit stored
    When both store it
    Then the total of each budget counts the request once
    And the ledger holds one row for each budget

  @integration
  Scenario: A second sender that knows one budget more charges only that one
    Given two senders of the same request's debit that both find no debit stored
    And the second one also charges a budget that the first one does not know
    When both store it
    Then the total of each budget counts the request once

  @integration
  Scenario: A repeated debit in one flush with another request takes nothing from that one
    Given two senders of one request's debit and a sender of another request's debit to the same budget
    When the server stores the repeated debit and the other request's debit in one flush
    Then the total of the budget counts each request once

  @unit
  Scenario: A debit that fails has no insert under way
    Given a request that charges two budgets, each with an insert of its own
    When the insert of the first budget fails while the other one is under way
    Then the debit fails with that failure once the other insert ended

  @unit
  Scenario: A debit is stored on a server that takes no insert token for a view
    Given a ClickHouse server that refuses an async insert whose token counts for a view
    When a request is debited
    Then the debit is stored without a token
    And the project's next debit is sent without a token at once

  @integration @unimplemented
  Scenario: Cost attribution uses provider-reported tokens × pricing catalog
    Given a gateway request completes with provider-reported usage
      { prompt_tokens: 1000, completion_tokens: 500 }
    And the control plane's pricing catalog has per-token costs for the resolved model
    When the ingest seam prices the outcome and the debits process writes the rows
    Then AmountUSD is derived from provider tokens × unit cost
    And the gateway's pre-request cost estimate is used only for pre-flight
      budget-check gating, never for the ledger

  @integration @unimplemented
  Scenario: Enforcement spend reads the ClickHouse scope-totals rollup
    Given project "gateway-demo" has a monthly budget with limit $100
    And 42.00 USD of spend has been attributed to this project this month
    When the control plane serves the gateway an enforcement spend figure
    Then the figure is derived from sumMerge(SpendUSD) on gateway_budget_scope_totals
      bounded to the current month's PeriodStart
    And it reports 42.00 spent against the 100.00 limit
    And no Postgres gatewayBudgetLedger row is read

  # ============================================================================
  # Spend must read back for every window offered
  # ============================================================================
  #
  # Spend is written to the ledger by the debits process and read back from
  # the pre-aggregated rollup. The two sides bucket spend into periods, and they
  # only ever agree if they compute the start of the period the same way. When
  # they disagree the write lands in a bucket the read never looks at, so a
  # budget accrues nothing forever, blocks nothing, and warns about nothing,
  # while the UI reports a confident zero.

  @integration
  Scenario Outline: Spend recorded against a budget is visible on that budget
    Given a budget with window "<window>" and limit $0.0001
    When $0.001 of spend is recorded against it
    Then the budget reports non-zero spend
    And it reports itself as over its limit

    Examples:
      | window |
      | minute |
      | hour   |
      | day    |
      | week   |
      | month  |
      | total  |

  # The ledger's OccurredAt column carries no timezone, so the rollup's
  # period truncation follows the ClickHouse server timezone unless the
  # view pins one. The reader always computes period starts in UTC. On a
  # server whose default timezone is not UTC, an unpinned view buckets
  # DAY, WEEK, and MONTH spend at local midnight while the reader asks
  # for UTC midnight: the same never-readable-bucket failure, reachable
  # by deployment configuration instead of code drift.
  @integration
  Scenario: Spend stays visible when the ClickHouse server does not run in UTC
    Given the underlying spend store computes period boundaries in its own local timezone
    And a budget for each of the day, week, and month windows
    When spend is recorded against each budget
    Then each budget reports non-zero spend

  # Period boundaries are part of the rollup's key, and the rollup is what
  # every read and every enforcement decision consults. When the key moves
  # to UTC boundaries, spend already recorded under local boundaries must
  # be carried across by rebuilding the rollup from the ledger, which keeps
  # every debit. Otherwise an org that spent $800 of a $1000 monthly budget
  # before the upgrade would read $0 after it and sail past its cap.
  @integration
  Scenario: Spend recorded before the rollup rebuild still counts after it
    Given the underlying spend store computes period boundaries in its own local timezone
    And day, week, and month budgets already carry recorded spend
    When the deployment is upgraded to compute period boundaries in UTC
    Then each budget reports exactly the spend recorded before the rebuild
    And spend recorded on boundaries that were already UTC is unchanged
    And a budget blocks when spend recorded before and after the rebuild together pass its limit

  @integration
  Scenario: A blocking budget blocks once its recorded spend passes the limit
    Given project "gateway-demo" has a blocking budget of $0.0001 for today
    When enough gateway traffic is recorded to pass $0.0001
    Then a further request through "prod-key" is refused for going over budget
    And the refusal names the budget that was exceeded

  @integration
  Scenario: A blocking budget warns before it blocks
    Given project "gateway-demo" has a blocking budget of $0.0001 for today
    When recorded spend reaches 80% of the limit but has not passed it
    Then a request through "prod-key" still reaches the provider
    And the response carries a budget warning

  # ============================================================================
  # Keeping the gateway's cached spend fresh
  # ============================================================================
  #
  # After each gateway request the platform tells the gateway to drop the spend
  # figures it has cached, so the next request re-reads them. Every request
  # doing that costs every other key in the project a cache miss, and the
  # notices are interchangeable: one of them refreshes everything the rest
  # would have. So they are collapsed to one per project per short window.
  #
  # Collapsing them is only safe where nothing is being enforced on the number.
  # A budget that blocks decides whether the next request is refused, so its
  # notice is never held back; a budget that only warns is advisory, and a
  # slightly later warning costs nothing anyone acts on.

  @unit
  Scenario: A blocking budget's spend update is never held back
    Given a project whose budget refuses requests once it is exceeded
    And the project already sent a spend update moments ago
    When another request records spend against that budget
    Then the gateway is told immediately that the spend changed
    And how fast a refusal takes effect is unchanged

  @unit
  Scenario: Repeat updates for a warn-only budget collapse into one
    Given a project whose budget only warns when it is exceeded
    And the project already sent a spend update moments ago
    When another request records spend against that budget
    Then no second update is sent for it
    And the spend itself is still recorded in full

  # ============================================================================
  # Provider-filtered budgets
  # ============================================================================
  #
  # A budget can name a provider, in which case it counts and constrains only
  # what is dispatched to that provider. Because it constrains one vendor
  # rather than the whole request, a breach removes that vendor from the
  # candidates rather than refusing the call: with somewhere else to go the
  # request is served, and only when nothing is left does it fail, naming
  # the budget that emptied the list.

  @integration
  Scenario: A breached provider-filtered budget takes that provider out of the running
    Given a key that can reach two providers
    And a blocking budget on one of them that is over its limit
    When a request arrives that either provider could serve
    Then the request is served by the other provider
    And no budget-exceeded error is returned

  @integration
  Scenario: A request with nowhere left to go is refused and says why
    Given a key whose only usable provider has a breached blocking budget
    When a request arrives
    Then the request is refused for going over budget
    And the refusal names the budget that ran out

  @integration
  Scenario: A warning-only provider budget lets the provider keep serving
    Given a key that can reach one provider
    And a warning budget on that provider that is over its limit
    When a request arrives
    Then the provider still serves it
    And the response carries a budget warning naming that budget

  @integration
  Scenario: Spend is attributed to the provider that actually served the request
    Given a budget that counts one provider only
    And a budget on the same target that counts every provider
    When a request is served by a different provider
    Then only the unfiltered budget's spend goes up
    # The debit records the provider it was dispatched to, so a filtered
    # budget accrues its own spend and nobody else's.

  @unit
  Scenario: A request refused before dialing attributes spend to no provider
    Given a virtual key with two credentials in its fallback chain
    When the gateway refuses the request on a credential before dialing it
    Then the trace names only a credential that was actually dialed
    And names none when no credential was dialed

  # ============================================================================
  # Where spend is read from
  # ============================================================================
  #
  # Spend per key is read from the trace cost path, not from the budget
  # ledger. The ledger exists per budget: it is written once per applicable
  # budget, and not at all for a key nobody has capped. Reading a key's spend
  # from it reported $0.00 for every uncapped key and multiplied the spend of
  # every key covered more than once, and those are exactly the numbers the
  # keys table shows and the Usage tab has to agree with.

  @integration
  Scenario: A key with no budget still reports what it spent
    Given a virtual key with no budget of any kind covering it
    When it is used and the traffic has been processed
    Then its spend is visible on the key
    And it is visible on the Usage tab

  @integration
  Scenario: A key covered by several budgets is not counted once per budget
    Given a virtual key covered by an organization budget and a project budget
    When it makes one request costing a known amount
    Then its reported spend is that amount, not a multiple of it

  @integration
  Scenario: Spend from minutes ago is inside the window the page asks for
    Given a request made a minute ago
    When the last 30 days are requested
    Then that request is included
    # The pages ask for a rolling window ending now, not a window ending at
    # the last complete day. Spend does not wait for a day boundary.

  @integration
  Scenario: The window start is inclusive and the window end is exclusive
    Given a request made at a known instant
    When a window starting at exactly that instant is requested
    Then the request is included
    And a window ending at exactly that instant excludes it

  @integration
  Scenario: Usage is read across an organization's projects in one statement
    Given requests for one key that landed in two projects of the organization
    When usage is read over the organization's projects
    Then both requests are counted, each once
    And a request in a project outside that set is not counted
    # One statement per project fills the ClickHouse statement queue in an
    # organization with many projects, and the Usage page is refused.

  @integration
  Scenario: A re-projected trace is counted once, at its latest cost
    Given a trace whose cost was written once and then corrected
    When spend is read before the two writes have been merged
    Then the trace counts once, at the corrected cost

  @unit
  Scenario: A usage page left open keeps asking for a window that ends now
    Given the usage page is open showing the last 30 days
    When a day passes without the page being reloaded
    Then the window it asks for still ends now
    # A window frozen at page load is how a dashboard left open overnight
    # ends up a day behind: the spend arrived, the page just stopped asking
    # for it.

  @unit
  Scenario: The window keeps its length as it rolls
    Given the usage page is showing the last 7 days
    When the window rolls forward
    Then it is still 7 days wide

  @integration
  Scenario: Spend is reported per key with its own daily and model split
    Given a key with traffic across models
    When its usage is requested
    Then the total, the per-day split and the per-model split all come from the same source
    # A total that disagrees with its own breakdown is worse than either.

  @integration
  Scenario: Spend that lands in the key's trace project is visible from anywhere in the organization
    Given an organization-scoped key whose traces land in its trace project
    When its usage is read while another project is selected
    Then the Usage page reports the same spend the keys table shows
    # Traces carry the tenant of the key's trace destination (for org- and
    # team-scoped keys, the governance project), not of whichever project
    # the viewer happens to have selected. Usage reads span the
    # organization's projects for exactly the reason the spend column does;
    # reading one project is how the page said "No usage" under a table
    # full of spend.

  @integration
  Scenario: Changing the window or clearing the key filter keeps the browser on the usage page
    Given the usage page is open filtered to one key
    When the key filter is cleared or a different window is picked
    Then the browser is still on the gateway usage page
    And only the query string changed
    # The filter controls rebuild their URL from the resolved route
    # pattern. When the pattern resolver had no literal entry for the
    # usage page, the /settings wildcard won and the rebuilt URL collapsed
    # to the bare settings root, dropping the person out of the page they
    # were filtering.

  # ============================================================================
  # Making a budget that cannot work visible
  # ============================================================================

  @integration
  Scenario: A budget whose spend cannot be totalled says so instead of showing zero
    Given a budget exists
    But spend totals cannot be read right now
    When I open the Budgets list
    Then the budget does not claim "$0.00 spent, 0% of limit"
    And it tells me its spend is unavailable

  @visual
  Scenario: The Budgets screen surfaces that spend is not being totalled
    Given spend totals cannot be read right now
    When I open the Budgets list
    Then a notice tells me spend figures are unavailable and budgets are not being enforced

  @integration
  Scenario: A budget warns when no key can ever spend against it
    Given project "gateway-demo" has a budget scoped to project "gateway-demo"
    But every active key in the organization is scoped to team "platform"
    When I open the Budgets list
    Then the budget warns that no active key sends traffic it can see
    And the warning names which scopes the organization's keys actually use

  @integration
  Scenario: A budget that some key can spend against carries no warning
    Given project "gateway-demo" has a budget scoped to project "gateway-demo"
    And an active key is scoped to project "gateway-demo"
    When I open the Budgets list
    Then the budget carries no scope warning

  @integration
  Scenario: A per-person budget anchored on a key that serves traffic carries no warning
    Given a per-person budget is anchored on virtual key "gateway-demo-key"
    And that key is active
    When I open the Budgets list
    Then the budget carries no scope warning

  @integration
  Scenario: A per-person budget anchored where no key sends traffic warns
    Given a per-person budget is anchored on project "retired"
    But no active key sends traffic to project "retired"
    When I open the Budgets list
    Then the budget warns that no active key sends traffic it can see

  @integration
  Scenario: A group budget carries no warning when a member holds a key
    Given a group budget targets group "platform"
    And an active key is attributed to a member of group "platform"
    When I open the Budgets list
    Then the budget carries no scope warning

  @integration
  Scenario: A group budget warns when its members' traffic cannot be attributed to them
    Given a group budget targets group "platform"
    And the only active key a member of "platform" holds is attributed to nobody
    When I open the Budgets list
    Then the budget warns that no active key sends traffic it can see

  # ============================================================================
  # Window resets
  # ============================================================================

  @integration @unimplemented
  Scenario: Monthly budget resets at month start
    Given project has limit $100 for window "month" with last reset on 2026-04-01T00:00Z
    When the wall clock crosses 2026-05-01T00:00Z
    Then no ledger row is mutated: the month's PeriodStart advances, and the new period reads zero spend
    And the next_reset_at is advanced to 2026-06-01T00:00Z
    And a "budget.window.reset" event is recorded

  # A budget's timezone moves its calendar boundaries to local midnight. The
  # enforcement read, the bundle the gateway enforces on, and the period the
  # API, CLI and UI report all take it from one function, so they agree.

  @unit
  Scenario: Day, week and month windows roll at midnight in the budget's timezone
    Given a budget with window "day" and timezone "Europe/Amsterdam"
    When the clock reads 2026-07-15T21:30Z
    Then its current period started at 2026-07-14T22:00Z, which is 00:00 in Amsterdam
    And its next reset is 2026-07-15T22:00Z, not 2026-07-16T00:00Z
    And a "week" budget in that zone starts on Monday 00:00 Amsterdam time
    And a "month" budget in that zone starts on the 1st at 00:00 Amsterdam time

  @unit
  Scenario: A local-midnight boundary stays at midnight across a daylight saving change
    Given a budget with window "day" and timezone "America/New_York"
    When the clocks spring forward on 2026-03-08
    Then that day's period lasts 23 hours and the next one starts at 00:00 New York time
    And when the clocks fall back on 2026-11-01 that day's period lasts 25 hours
    And a "week" or "month" period spanning the change still starts and ends at local midnight

  @unit
  Scenario: Minute and hour windows roll on UTC whatever the budget's timezone
    Given a budget with window "hour" and timezone "Asia/Kolkata"
    When the clock reads 2026-07-15T10:45Z
    Then its current period started at 2026-07-15T10:00Z, not 10:30Z
    And its spend is still served from the calendar rollup

  @unit
  Scenario: A budget with no usable timezone rolls on UTC
    Given a budget whose timezone is empty, missing or not a known IANA zone
    Then its windows roll at 00:00 UTC exactly as before
    And its spend is still served from the calendar rollup

  @unit
  Scenario: Spend for a non-UTC budget is read from its local period start
    Given a budget with window "day" and timezone "Asia/Tokyo"
    When spend is read for it
    Then the read is floored at 00:00 Tokyo time rather than served from the UTC rollup
    And a reset inside that local day floors the read at the reset instant until the next local midnight

  # ============================================================================
  # Anchored budget cycles
  # ============================================================================
  #
  # Cyclic windows are calendar aligned by default: a month budget starts on
  # the 1st, a week budget on Monday. A budget created with a cycle anchor
  # cycles from that instant instead, so a customer whose own billing runs
  # from the 17th gets a gateway period that lines up with their invoice.
  # The anchor is the phase of the cycle and never moves: it is set at create
  # and immutable after, because moving it would redraw every period the
  # budget has already reported and enforced on.

  @unit
  Scenario: An anchored cycle starts periods at the anchor instant, not the calendar
    Given a budget with window "month" anchored at 2026-06-17T09:00Z
    When the clock reads 2026-07-15T00:00Z
    Then its current period started at 2026-06-17T09:00Z
    And its next boundary is 2026-07-17T09:00Z
    And the period rolls at that instant, not at 2026-07-01T00:00Z

  @unit
  Scenario: A month cycle anchored past the 28th clamps into shorter months and springs back
    Given a budget with window "month" anchored at 2026-01-31T10:00Z
    Then its periods start on Jan 31, Feb 28, Mar 31, Apr 30, May 31, Jun 30 and Jul 31, each at 10:00Z
    And the same anchor in a leap year clamps to Feb 29 instead of Feb 28
    And every period clamps from the original anchor day, so a short month never moves the billing day permanently

  @unit
  Scenario: An anchored budget floors every read at its own period start
    Given a budget with window "month" anchored at 2026-06-17T09:00Z
    When spend is read for it
    Then the read is floored at the anchored period start rather than served from the calendar rollup
    And a budget anchored to a future instant floors at that instant, so its spend reads zero until the period opens

  @unit
  Scenario: A reset inside an anchored period forgives spend until the next anchored boundary
    Given a budget with window "month" anchored at 2026-06-17T09:00Z
    And it was reset at 2026-07-02T14:00Z
    When spend is read before 2026-07-17T09:00Z
    Then the read is floored at the reset instant, so the forgiven spend stays forgiven
    But from 2026-07-17T09:00Z the floor returns to the anchored schedule
    And the reset never re-phases the cycle

  @unit
  Scenario: A cycle anchor needs a cyclic window
    When I create a budget with window "total" or "manual" and a cycle anchor
    Then creation is rejected with "gateway_budget_cycle_anchor_invalid"
    And the safe message is "That window does not cycle, so it cannot take a cycle anchor"
    And the fault is the customer's, so the refusal is routine rather than an incident
    And "meta.window" echoes the window that was sent, which is the caller's own value
    And the customer reads that the window has no start date to set, and the two ways out: pick a window that rolls, or drop the start date
    Because neither window rolls, so there is no cycle for an anchor to phase

  @unit
  Scenario: The reported period is computed at read time, not stored
    Given a calendar month budget created in March and never reset
    When I read it in July
    Then it reports the July period, not the stored March columns
    And an anchored budget reports its own anchored bounds
    And "total" and "manual" budgets keep their stored pair and far-future sentinel

  @integration
  Scenario: An anchored budget counts spend across a calendar boundary until its own period rolls
    Given a budget with window "month" anchored at 2026-06-17T09:00Z
    And a debit occurred at 2026-06-20T00:00Z, inside the anchored period but in the previous calendar month
    When spend is read at 2026-07-15T18:00Z
    Then the debit counts, because the anchored period is still open
    But when spend is read at 2026-07-20T00:00Z it does not, because the anchored period rolled on the 17th

  @integration
  Scenario: Anchored and calendar siblings on one key total their own periods
    Given a virtual key carries an anchored month budget and a calendar month budget
    And a debit was backdated into the anchored period but before the calendar month started
    When spend is read for both
    Then the backdated debit counts on the anchored budget only
    And a fresh debit counts once on each, never twice on either

  @integration
  Scenario: Resetting an anchored budget rejoins the anchor schedule
    Given an anchored budget with spend in its current period
    When I reset it
    Then its spend reads zero
    And its reported reset instant is the next anchored boundary, not one window from now
    And after that boundary passes the floor is back on the anchor's schedule

  @unit
  Scenario: A breach fires once per anchored period
    Given an anchored budget that crosses its limit
    Then the crossing is stamped with the anchored period start, not the calendar one
    And a second crossing inside the same anchored period is the same event
    And the first crossing after the anchored rollover is a new one

  @integration
  Scenario: Creating an anchored budget reports its true cycle on the wire
    When I create a budget over REST with "cycle_anchor_at" set a few days in the past
    Then the response echoes "cycle_anchor_at"
    And "current_period_started_at" and "resets_at" describe the anchored period, not the calendar one
    And reading the budget back agrees with what create returned
    And a patch naming "cycle_anchor_at" leaves it untouched, because the anchor is immutable

  @integration
  Scenario: A cycle anchor is rejected on windows that do not cycle
    When I create a budget over REST with window "manual" or "total" and "cycle_anchor_at" set
    Then the request is rejected with 400 and code "gateway_budget_cycle_anchor_invalid"
    And the body carries the safe message "That window does not cycle, so it cannot take a cycle anchor"
    And "meta.window" echoes the window that was sent
    And nothing was created
    But the same windows are accepted without one

  # ============================================================================
  # Dashboard and spend visibility
  # ============================================================================

  # A per-person template is one row that fans out into one bucket per end
  # user, so no single total describes it. What the screens report instead is
  # the cap each person carries and how many people have passed it.

  @integration
  Scenario: A per-person template counts the people it has seen and the people over cap
    Given a "$1.00 per person" template anchored on virtual key "prod-openai"
    And 10 end users have spent against it this period
    And 3 of them have spent $1.00 or more
    When the budget list totals its spend
    Then the template reports 10 end users seen and 3 over cap
    And an end user at exactly the limit counts as over, matching what the gateway blocks on

  @integration
  Scenario: A per-person template counts an unpriced user but not a user who only ever failed
    Given a "$1.00 per person" template anchored on virtual key "prod-openai"
    And one end user's only requests were served by a model with no price
    And another end user's only requests all failed
    When the budget list totals its spend
    Then the unpriced end user counts as seen, spending $0.00
    But the end user who only ever failed does not count as seen

  @integration
  Scenario: A per-person template only counts buckets under its own anchor
    Given a "$1.00 per person" template anchored on virtual key "vk_anchor"
    And spend exists on a bucket keyed to the bare anchor with no end user
    And spend exists under a different anchor whose id starts with "vk_anchor"
    When the budget list totals its spend
    Then neither the bare-anchor row nor the other anchor's buckets are counted

  @integration
  Scenario: A provider-filtered template and its unfiltered twin never count each other's people
    Given an unfiltered "$1.00 per person" template on virtual key "prod-openai"
    And an OpenAI-filtered "$1.00 per person" template on the same key
    When the budget list totals both
    Then the unfiltered template counts only buckets carrying no provider suffix
    And the filtered template counts only buckets carrying its own provider suffix

  @integration
  Scenario: Resetting one end user's period drops them from the count until they spend again
    Given a "$1.00 per person" template with 2 end users over cap
    When one of those end users has their own bucket period reset
    Then that end user no longer counts as seen or over cap
    And the other end user's standing is untouched

  @unit
  Scenario: The budget list shows a per-person template as a cap and a headcount
    Given a "$1.00 per person" template with 10 end users seen and 3 over cap
    When I open the Budgets list
    Then the row headlines "$1.00 per person" instead of a single spend total
    And it reads "3 of 10 people over cap"
    And the bar is filled 3/10 and coloured red because somebody is over

  @unit
  Scenario: A per-person template nobody has used yet says so instead of showing a dash
    Given a "$1.00 per person" template no end user has spent against
    When I open the Budgets list
    Then the row reads "0 of 0 people over cap" with an empty bar
    And the bar is not red, because nobody is over

  @visual
  Scenario: Budget detail drawer shows current spend, projection, and top consumers
    Given a monthly budget "demo-month" is 60% spent
    When I open the budget detail drawer
    Then I see current spend, limit, projection to end of window,
      top 5 virtual keys by spend, top 5 models by spend,
      and a reset countdown

  @integration
  Scenario: Budget list Scope column renders the shared scope chip on one line
    Given budgets exist scoped to "organization acme-demo", "team platform",
      "project gateway-demo", "virtual_key prod-openai", "principal user@acme.com",
      and a per-person allowance anchored on "virtual_key prod-openai"
    When I open the Budgets list
    Then each row's Scope cell is one line: the scope kind's icon and the target's name
    And the identifier that used to follow the name in parentheses is only in the chip's tooltip
    And every kind names itself in its tooltip rather than borrowing the project chip

  @integration
  Scenario: Budget list links a virtual-key scope to that key
    Given a budget scoped to "virtual_key prod-openai"
    When I open the Budgets list
    Then its Scope cell is a key chip naming "prod-openai"
    And following it opens that key's detail page

  @integration
  Scenario: Budget list keeps the per-member marker on a group scope
    Given a budget scoped to a group of 4 people
    When I open the Budgets list
    Then its Scope cell names the group and still marks the limit as per member
    And the member count is in the chip's tooltip rather than on a second line

  @visual
  Scenario: Budget detail header surfaces Audit history even after archive
    Given budget "demo-month" was archived yesterday
    When I open its detail page
    Then Edit and Archive buttons are hidden (archived — actions are no-op)
    But the "Audit history" button is still visible and deep-links to
      /settings/audit-log?targetKind=budget&targetId=budget_…

  @visual
  Scenario: Budget detail Recent debits humanises When + Amount columns
    Given budget "demo-month" has 300+ ledger debits across the last 30 days
    When I open the detail page and scroll to "Recent debits"
    Then the When column shows "3h ago" / "2d ago" with exact timestamp on hover
    And the Amount column uses smart decimals — 4 places for ≥$1, 5 for 1¢-$1, 6 below 1¢
    And the Status column uses colored badges (green success, orange provider_error, red blocked)

  @visual
  Scenario: Running close to hard cap surfaces a banner
    Given a budget is ≥ 90% spent with on_breach "block"
    When I am on any AI Gateway screen
    Then I see a warning banner "project/gateway-demo — monthly budget at 92%"
    And the banner links to the budget detail drawer

  # ============================================================================
  # Permissions (RBAC)
  # ============================================================================

  @integration @unimplemented
  Scenario: Only users with gatewayBudgets:manage can create or edit
    Given I am a Member with gatewayBudgets:view but not gatewayBudgets:manage
    When I open the Budgets section
    Then the "New budget" button is disabled
    And the API rejects creation with "forbidden"

  @integration @unimplemented
  Scenario: Viewing your own spend requires gatewayBudgets:view
    Given I am a Viewer with no gatewayBudgets:* permissions
    When I open the AI Gateway section
    Then the "Budgets" nav item is hidden
    And direct URL access returns a 403 page with a "request access" link

  # ============================================================================
  # Money exactness
  #
  # A request is priced once, as an integer number of nano-USD, and the spend
  # events publish that integer. A budget is the same money seen from the other
  # side, so the two have to agree to the nano or a customer reconciling their
  # spend against their cap finds a gap nobody can explain.
  # ============================================================================

  @integration
  Scenario: A budget totals a cost that is not a whole number of microdollars
    Given a virtual key with a monthly budget
    And the key serves a request priced at 73950 nano-USD
    When I read the budget
    Then its spend reads 73950 nano-USD
    And its spend reads "0.00007395" in dollars

  @integration
  Scenario: Per-request rounding does not accumulate across requests
    Given a virtual key with a monthly budget
    And the key serves three requests each priced at 24650 nano-USD
    When I read the budget
    Then its spend reads 73950 nano-USD
    And not the 75000 that rounding each request first would have reported

  @integration
  Scenario: A budget reading from its own boundary stays exact
    Given a virtual key with a manual-window budget
    And the key serves three requests each priced at 24650 nano-USD
    When I read the budget
    Then its spend reads 73950 nano-USD

  @integration
  Scenario: A budget and its spend events report the same integer
    Given a virtual key with a monthly budget
    And the key serves requests priced at amounts below one microdollar
    When I read the budget over the public API
    Then spent_nano_usd equals the sum the spend events carry
    And spent_usd is that integer rendered, not a figure rounded before it

  @unit
  Scenario: A per-person template reports no total of its own
    Given a per-person template budget whose seats have spend
    When I read the template row
    Then spent_usd and spent_nano_usd are both null
    And the seats it is watching are reported as end_users_seen and end_users_over

  # The config endpoint reads live spend from ClickHouse for every budget the
  # key is bound by. A replica busy with a backup once held that read for 40s,
  # past the gateway's 10s config fetch timeout, and the gateway answered 503
  # for a key it was serving. The read is bounded; the stored spend ships
  # instead of the key's whole config going missing.
  @integration @regression
  Scenario: A slow spend read does not hold up the key's config
    Given a virtual key bound by a budget whose stored spend is 12.34 USD
    And the ClickHouse spend read does not answer
    When the gateway fetches the key's config
    Then the config is returned within the spend read deadline plus overhead
    And the budget ships its stored spend
    And the abandoned spend read is cancelled

  # Budget detail page: the scope target and ledger status come off the wire as
  # read; the page renders what it is given rather than assuming a narrower shape.
  @integration
  Scenario: A budget whose scope target cannot be named still opens
    Given a budget whose scope target is no longer resolvable
    When a manager opens the budget's detail page
    Then the page shows the budget's raw scope id in place of the target name

  @integration
  Scenario: A ledger line with an unrecognised status is still listed
    Given a budget with a recent debit whose status the page does not know
    When a manager opens the budget's detail page
    Then the debit is listed with its status shown as the wire sent it, not lower-cased
