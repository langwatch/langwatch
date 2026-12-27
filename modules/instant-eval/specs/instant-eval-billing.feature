Feature: Instant Evals are metered on the gateway spend spine, reported to Stripe, and free up to a budget

  As the platform
  I want every judged query and run recorded as one spend record, billed monthly, and free until a budget is spent
  So that the customer pays for what was judged, a project budget caps it, and a free organization can try it first

  Issue: Instant Evals, PR 5. ADR-153 §8.

  The shape:
  - One spend record per query or run on the same ledger the AI Gateway writes, `gateway_spend`,
    so the spend page, the budget debits and the billing meter read it with no new table.
  - The record is one confirmed outcome with no admission: the spine already accepts an outcome
    that states its own attribution, and a judgement has no in-flight phase to admit.
  - A run or a query sends its record through the Instant Evals judge, which prices it, and gateway
    writes the ledger row from the judge's priced fact (ADR-174 decision 13).
  - The customer price rides the record as its cost. Our own cost and the request count ride the
    metadata beside it, so the margin is recoverable without recomputing a rate that will change.
  - A Stripe meter, `langwatch_instant_eval_usd`, receives the month's price per organization.
  - An organization with no paid plan may spend one dollar on Instant Evals in total.

  Rule: A judged query or run is one spend record

    @unit
    Scenario: A finished run is one confirmed spend record addressed by the run
      Given a run that judged two thousand input tokens over forty rows
      When its spend is recorded
      Then one spend record is sent through the Instant Evals judge
      And its request id is the run's own id under the instant eval prefix
      And it carries the run's input tokens, its request count and the run

    @unit
    Scenario: A run's ledger row is written from the judge's priced record
      Given a run's spend the Instant Evals judge priced
      When gateway writes its ledger row
      Then its request type is instant_eval, its model is the classifier's and it names no virtual key
      And its input tokens are the run's and its cost is the customer price in nano dollars
      And its metadata carries our own cost, the request count and the run

    @unit
    Scenario: A synchronous query is one confirmed spend record with a fresh id
      Given a query that judged five hundred input tokens
      When its spend is recorded
      Then one spend record is sent through the Instant Evals judge with a fresh instant eval query id
      And it names no run

    @unit
    Scenario: A run's or a query's spend record keeps the output tokens its judgements reported
      Given a run or a judged query whose judgements reported output tokens
      When its spend is recorded
      Then the record and the judge's priced fact carry the summed output tokens beside the input tokens
      And its cost and price are the same as they were without them
      And a page event written before output tokens were kept counts as none

    @unit
    Scenario: A retried finish records the same request rather than a second one
      Given a run whose finish is delivered twice
      When its spend is recorded both times
      Then both outcomes carry the same request id
      # The spine keys its idempotency on the tenant, the request id and the
      # lifecycle step, so the second append is dropped by the event store.

    @unit
    Scenario: The record is billed against the project's organization and team
      Given a project of a team of an organization
      When a run's spend is recorded
      Then the outcome names that organization and that team
      # Which is what lets an organization or team gateway budget see it.

    @integration
    Scenario: A finished run lands one row on the spend ledger with the right amounts
      Given a run that judged input tokens
      When its spend is recorded and the outcome folds
      Then the ledger holds one confirmed row for the run
      And the row's cost is the customer price and its tokens are the run's

    @integration
    Scenario: A synchronous query lands one row on the spend ledger
      Given a query that judged input tokens
      When its spend is recorded and the outcome folds
      Then the ledger holds one confirmed row of request type instant_eval

    @unit
    Scenario: A record that cannot be dispatched is raised, not dropped
      Given an Instant Evals judge that cannot store the spend
      When a run's spend is recorded
      Then the failure is raised so the finish is delivered again

    @unit
    Scenario: A routed page that reports after its run finished is billed on its own
      Given a routed run that finished while one of its pages was still judging
      When that page reports its routed spend after the finish
      Then the page is billed on a spend record of its own, beside the run's record
      And only once the run's finish has landed, whichever reported first
      And its cost and price are added to the finished run's row
      So the row's cost and price always equal what the run's spend records bill
      And a late page that carries no routed spend changes nothing, as before the router

    @unit
    Scenario: What is billed beside a run is added to the run's price
      Given a run with a page attempt that was charged and then failed, or a send charged after it was given up on
      When that charge is recorded on a spend row of its own
      Then the run's cost and price grow by it, whether it lands before or after the run's finish
      And a run that counted no page still says what it was charged
      And the same charge recorded twice is added once
      And the check of a budget before the next page does not count it twice

    @unit
    Scenario: A charge added after a run ended reaches the page that is open on it
      Given a page open on a run that ended with nothing charged, whose counters have held still
      When a charge beside that run is billed
      Then the page is told to read the run again
      And it shows the new price, although no other counter moved
      And the run still settles once a read answers the same counters and price

    @unit
    Scenario: A charge beside a run is tried again before it is given up as lost
      Given a charge beside a run or a judged query whose spend row cannot be written
      When it is tried again
      Then every attempt carries the same request id, so it is charged once
      And a third failure is logged at error with what was spent, and adds nothing to the run's price

    @unit
    Scenario: A held late page is billed even when its run's finish never lands
      Given a routed run whose late page is held until the run's finish lands
      When the finish has not landed by the end of the hold
      Then the held page is billed on its own spend record without it
      And its amounts are logged at error, naming the run and the page
      And a finish that lands after all bills the page no second time
      And a run row update that fails after the page's spend is written is retried, then logged at error

  # ADR-174 decision 24. Rows that failed to judge are free unless a routed leg was already
  # paid for them (ADR-190 decision 3): the finish bills what the run's judged pages summed.
  Rule: A run that fails bills the pages it judged

    @unit
    Scenario: A run whose page fails on its last attempt bills the pages it judged
      Given a run whose first two pages were judged and recorded
      When its third page fails on its last attempt, or with an error the outbox will not retry
      Then the page's failure is recorded, and the run is not marked finished by the page itself
      And the run finishes as failed with the failure's code
      And the finish records one spend record for the tokens and cost the two judged pages summed
      And the run's free budget hold is released after that record
      And a failure that cannot be recorded leaves the run to the stall wake, which bills the same totals

    @unit
    Scenario: A run stopped by a budget between pages bills the pages judged before it
      Given a run whose judged pages took a blocking gateway budget to its limit
      When the next page is refused with instant_eval_gateway_budget_exceeded
      Then the run finishes as failed with instant_eval_gateway_budget_exceeded
      And the finish bills the tokens and cost of the pages judged before the stop

    @unit
    Scenario: A run that judged nothing before it failed costs nothing
      Given a run whose first page fails on its last attempt
      When the run finishes as failed
      Then the finish carries no tokens and no cost
      And no spend record is written, and the run's free budget hold is still released

    @unit
    Scenario: A failure delivered again is still one spend record
      Given a run whose page failure is recorded twice
      When both records reach the run
      Then both carry the same event key, so the second collapses
      And the run asks for one failed finish, under the run's one finish key
      And that finish records its spend under the run's own request id

  Rule: The spend page names the judged rows

    @unit
    Scenario: A spend row with no virtual key and the instant eval request type reads as Instant Evals
      Given a spend row of request type instant_eval
      When the spend page names its key
      Then it says Instant Evals rather than nothing

    @unit @integration
    Scenario: A spend row with no virtual key and the own decision model request type reads as Own model
      Given a spend row of request type instant_eval_decision_model
      When the spend page names its key
      Then it says Own model rather than nothing

  Rule: Instant Eval spend debits gateway budgets like any other spend

    @unit
    Scenario: A project budget sees an Instant Eval outcome
      Given an outcome with no virtual key and no provider
      When the debits process handles it
      Then it debits the organization, team and project budgets that apply
      # The debits process already takes an outcome that carries its own
      # attribution; the empty key and provider only narrow which budgets match.

  # The check is the gateway's own preflight for the project, under a key no
  # key budget names, so the organization, team and project budgets apply.
  # An own decision model is checked too: its provider usage is debited to the
  # same budgets (ADR-193).
  Rule: A gateway budget set to block stops Instant Evals

    @unit
    Scenario: A run is refused once a blocking budget is reached
      Given an organization on a paid plan whose project budget is set to block
      And the budget's spend is at its limit
      When a run is requested
      Then it is refused with instant_eval_gateway_budget_exceeded
      And the refusal names the budget, its scope, window, limit and spend
      And nothing is held or queued

    @unit
    Scenario: A budget set to warn never refuses a run
      Given an organization whose only reached budget is set to warn
      When a run is requested
      Then it is accepted

    @unit
    Scenario: A run under way stops between pages once its spend reaches a blocking budget
      Given a run whose judged rows have taken a blocking budget to its limit
      When the next page is asked for
      Then it is refused with instant_eval_gateway_budget_exceeded before anything is read
      And the check projects the run's own spend so far

    @unit
    Scenario: A judged query is refused once a blocking budget is reached
      Given a project whose blocking budget is at its limit
      When a statement calling an eval function is submitted
      Then it is refused with instant_eval_gateway_budget_exceeded before anything is held or judged

  Rule: The month's Instant Eval price is one Stripe meter per organization

    @unit
    Scenario: The meter is named langwatch_instant_eval_usd
      When the month's Instant Eval spend is reported
      Then the meter event is named langwatch_instant_eval_usd

    @unit
    Scenario: The value is the month's price in dollars to four places
      Given an organization whose Instant Eval spend this month is 12345678900 nano dollars
      And nothing reported yet
      When the month is reported
      Then the meter event's value is 12.3456

    @unit
    Scenario: A second report sends only the delta since the checkpoint
      Given a checkpoint that reported 1.0000 dollars
      And the month's spend is now 1.5000 dollars
      When the month is reported
      Then the meter event's value is 0.5000
      And its identifier names the meter, the month and both totals

    @unit
    Scenario: The Instant Eval meter keeps its own checkpoint
      Given an organization with billable events and Instant Eval spend in the same month
      When the month is reported
      Then each meter's checkpoint is written under its own name
      And the billable events identifier is unchanged from before the second meter existed

    @unit
    Scenario: The Instant Eval meter is reported only once Stripe holds it
      Given a Stripe mode whose catalog maps no Instant Evals meter yet
      And an organization with Instant Eval spend this month
      When the month is reported
      Then the events meter is reported as usual
      And no Instant Eval meter event is sent and its checkpoint is not advanced
      # Stripe accepts an event for a meter that does not exist and drops it
      # later, so reporting early would skip the usage for good. The first
      # report after the meter is mapped carries the month from zero.

    # Stripe bills a meter event no subscription line prices at nothing, so
    # sending it would advance the checkpoint and lose the charge (ADR-174 decision 18).
    @unit
    Scenario: Usage is held while the subscription carries no Instant Evals price
      Given a Stripe mode whose catalog maps the Instant Evals meter
      And an organization whose active Growth subscription in dollars has no Instant Evals price
      And Instant Eval spend this month
      When the month is reported
      Then no Instant Eval meter event is sent and its checkpoint is not advanced
      And no other report is scheduled for it
      And the billable events meter is reported as usual
      And a warning names the organization, the meter and the amount held

    @unit
    Scenario: A Growth subscription in euros without the euro Instant Evals price holds its usage
      Given an organization whose active Growth subscription is in euros with no Instant Evals price
      And Instant Eval spend this month
      When the month is reported
      Then no Instant Eval meter event is sent and its checkpoint is not advanced
      And the billable events meter is reported as usual
      # One bought before GROWTH_INSTANT_EVAL_EUR existed; with that line it is reported
      # (enterprise/modules/billing/specs/euro-usage-prices.feature).

    @unit
    Scenario: Usage is reported once the subscription carries the Instant Evals price
      Given an organization whose active subscription has the Instant Evals price
      And Instant Eval spend of 5.0428 dollars this month
      When the month is reported
      Then the Instant Eval meter event's value is 5.0428

    @unit
    Scenario: The first report after the Instant Evals price is added bills only from the line
      Given an organization whose usage was held for want of the Instant Evals price
      And it has no cancelled subscription whose line hands it an earlier start
      When the price is added to its subscription and the month is reported
      Then the spend is read from the moment the line was added, never the month's first day
      # Charges start from the moment the line is added; a cancelled line that ended with no gap
      # before it hands on its earlier start instead (ADR-174 decision 26).

    # Up to the free dollar used before upgrading never reaches the first invoice (ADR-174 decision 23, proposed in v22).
    @unit
    Scenario: Free use before an upgrade mid-month is not reported
      Given an organization whose usage-billed subscription started on the 10th of the month
      And Instant Eval spend both before and after the 10th
      When the month is reported
      Then the spend is read from the subscription's start to the month's end
      And the meter event carries only the spend since the upgrade

    @unit
    Scenario: A subscription older than the month reports the whole month
      Given an organization whose usage-billed subscription started before the month
      When the month is reported
      Then the spend is read from the month's start to the month's end

    @unit
    Scenario: A subscription with no recorded start reports the whole month
      Given an organization whose usage-billed subscription has no start date, or a connected account
      When the month is reported
      Then the spend is read from the month's start to the month's end

    @unit
    Scenario: A month that ended before the subscription started reports nothing
      Given an organization whose usage-billed subscription started after the month ended
      When that month is reported
      Then the spend read covers no time at all
      And no Instant Eval meter event is sent

    @unit
    Scenario: A month already reported is not lowered by the subscription window
      Given a checkpoint that reported 1.5000 dollars, free use before the upgrade included
      And the window from the subscription's start now reads 0.5000 dollars
      When the month is reported
      Then no Instant Eval meter event is sent and the checkpoint stays at 1.5000
      And spend past 1.5000 since the upgrade is reported as a positive delta

    @unit
    Scenario: A subscription replaced mid-month keeps the month's window
      Given an organization whose subscription was replaced by a new one on the 15th after the month was already reported
      When the month is reported
      Then the spend is read from the replaced subscription's start
      And spend since the last report is sent as a positive delta
      # The window only ever starts earlier within a month, so the floor never swallows new spend.

    @integration
    Scenario: The billing lookup reads every growth-seat period a month can overlap, newest first
      Given an organization with a live subscription, an ended one with both dates, a cancelled one with no start and a pending one with no end
      When its billing lookup is read from Postgres
      Then the periods are the live one and the ended one, newest start first
      And a live subscription with no recorded start comes before every dated one

    @unit
    Scenario: A subscription that cannot be read holds the Instant Eval usage and retries
      Given an organization whose subscription cannot be read from Stripe
      And Instant Eval spend this month
      When the month is reported
      Then no Instant Eval meter event is sent and its checkpoint is not advanced
      And the failed read is counted on the meter's checkpoint
      And another report is scheduled

    @unit
    Scenario: A price read that keeps failing stops at the circuit breaker
      Given an organization whose subscription read fails every time
      When the month is reported again and again
      Then the read is tried five times, each counted on the meter's checkpoint
      And then an alarm is logged and no further report is scheduled

    @unit
    Scenario: A price read that works again clears the failed reads
      Given an organization whose subscription read failed four times
      When the next read works and there is nothing to send, held or priced
      Then the meter's checkpoint counts no failures
      And a later failed read starts the count from one

    @unit
    Scenario: A pending total is replayed even while the price is missing
      Given a meter event whose send was cut off before it was confirmed
      And a subscription that no longer carries the Instant Evals price
      When the month is reported
      Then the pending total is sent again under its own identifier
      # Stripe forgets an identifier after a day; waiting for the price could count it twice.

    @unit
    Scenario: A re-priced Instant Evals line is still recognised
      Given a subscription whose Instant Evals line is on a newer price
      And that price carries the lookup key or the langwatch_key metadata GROWTH_INSTANT_EVAL_USD
      When the month is reported
      Then the usage is reported
      And a price named like it only in its nickname is not taken for it

    @integration
    Scenario: Only a subscription with the Instant Evals price reaches the Stripe simulator
      Given three usage-billed organizations with Instant Eval spend this month
      And one has a Growth subscription in dollars with no Instant Evals price
      And one has a Growth subscription in euros with no Instant Evals price
      And one has a Growth subscription in dollars with the Instant Evals price
      When the month is reported against the payment simulator
      Then the simulator holds no Instant Eval usage for the first two
      And the third's Instant Eval usage equals the month's price in dollars

    @unit
    Scenario: A month with no Instant Eval spend reports nothing on that meter
      Given an organization whose Instant Eval spend this month is zero
      When the month is reported
      Then no Instant Eval meter event is sent

    @unit
    Scenario: Instant Eval spend confirmed after the month's last trace is reported
      Given an organization whose last trace this month was already reported
      And a judged run whose spend gateway confirms after it, with no later trace
      When billing receives the confirmed spend
      Then the month's report runs and the Instant Eval meter receives the month's total
      # ADR-174 decision 20: one billing subscriber on gateway's confirmed spend covers runs,
      # judged queries, the routed judge and hosted Connect spend.

    @unit
    Scenario: Instant Evals no longer nudges the billing report itself
      Given a hosted Connect call whose spend is recorded
      Then Instant Evals dispatches nothing to billing
      # Billing reports the month from gateway's confirmed spend instead.

  Rule: A free organization may spend one dollar in total

    @unit
    Scenario: Under the budget a run is accepted
      Given an organization with no paid plan that has spent 0.99 dollars on Instant Evals
      When a run is requested
      Then it is accepted

    @unit
    Scenario: At the budget a run is refused
      Given an organization with no paid plan that has spent 1.00 dollars on Instant Evals
      When a run is requested
      Then it is refused with instant_eval_free_budget_exhausted
      And the refusal names what was spent and the budget

    @unit
    Scenario: At the budget a synchronous judged query is refused
      Given an organization with no paid plan that has spent the budget
      When a statement calling an eval function is submitted
      Then it is refused with instant_eval_free_budget_exhausted before anything is judged

    # A run records its spend once, when it finishes, so the ledger knows
    # nothing about a run already under way. The page check counts what the run
    # has judged so far, which is what stops one accepted run from judging its
    # whole selection past the budget.
    @unit
    Scenario: A run under way stops when its own judging crosses the budget
      Given a free organization whose recorded spend is under the budget
      And a run whose judged rows have already taken it past the budget
      When the next page is asked for
      Then it is refused with instant_eval_free_budget_exhausted
      And the refusal counts the run's own spend alongside the recorded spend

    @unit
    Scenario: A paid organization has no budget
      Given an organization on a paid plan that has spent ten dollars on Instant Evals
      When a run is requested
      Then it is accepted

    # The ledger learns about a run when the run finishes, so an admission
    # check that read the ledger alone would admit any number of runs while
    # none had landed a row. A hold is the run's expected price, kept from
    # acceptance until its spend lands, and every check counts the holds.
    @unit
    Scenario: A run holds its estimated price when it is accepted
      Given a free organization under its budget
      When a run is requested
      Then its estimated price is held under the run's id before the run is queued

    @unit
    Scenario: Runs accepted together share the budget
      Given a free organization with sixty cents of budget left
      When two runs estimated at forty cents each are requested at once
      Then the first is accepted and the second is refused with instant_eval_free_budget_exhausted

    @unit
    Scenario: A run under way counts the runs accepted beside it
      Given a free organization with a run under way and another run's hold
      When the run under way asks for its next page
      Then the check counts the other run's hold and this run's own judging, not its own hold

    @unit
    Scenario: A hold is released when the run's spend lands
      Given a run whose spend was just recorded
      When it finishes, on any outcome
      Then its record names its hold, which the judge's spend row releases once it counts the spend
      And a run that spent nothing releases its hold at once
      And the next check reads the spend again

    @unit
    Scenario: A hold the worker released does not admit the api's next run against a stale spend
      Given a free organization whose budget covers one run, and the api read its spend a moment ago
      When that run is accepted, finishes on the worker, records its spend and releases its hold
      Then the next two runs the api is asked to start are refused with instant_eval_free_budget_exhausted

    @unit
    Scenario: A run that could not be queued holds nothing
      Given a free organization whose run was accepted but never queued
      When the queue refuses it
      Then the hold taken for it is released

    # Synchronous judging is restored (Alex, 2026-10-06, "Inline eval" and "Judge cycle").
    @unit
    Scenario: A judged query holds its ceiling while it judges
      Given a free organization under its budget
      When a statement calling an eval function is run
      Then the price of the whole query token budget is held before anything is judged
      And the query's spend record names the hold, which the judge's spend row releases once it counts the spend

    @integration
    Scenario: Holds are shared across processes
      Given two processes accepting runs for one organization
      When each holds an amount against the same budget
      Then the second sees the first's hold, and a released hold no longer counts

    # The judge's spend row lands before the gateway ledger's and releases the hold that stood
    # for it, so a run or a judged query that read the ledger missed a single judge call's charge
    # in between (ADR-174 decision 8). They read the judge's spend total instead.
    @unit
    Scenario: The spend is the judge's spend total for the organization
      Given an organization whose judge spend records 1.10 dollars across its projects
      When the budget is checked for any of its projects
      Then the spend is 1.10 dollars and the run is refused

    @unit
    Scenario: A run counts a single judge call's charge the ledger has not learned yet
      Given a free organization whose judge spend counts a single call's charge the gateway ledger has not yet
      When a run or a judged query asks to hold a price that would take that spend past the budget
      Then it is refused with instant_eval_free_budget_exhausted
      And a page of a run under way is refused the same way

    @integration
    Scenario: A judge call's row landing while a run takes its hold still counts
      Given a free organization with a single judge call's charge held on a real Redis
      When that call's spend row lands and releases its hold between the run reading the spend and taking its hold
      Then the run is refused with instant_eval_free_budget_exhausted and holds nothing
      And a page check that reads the spend while the row lands counts the charge

    @unit
    Scenario: A hold whose second spend read fails is given back
      Given a free organization whose run has taken its hold
      When the spend read after the hold fails
      Then the hold is released and the read's failure is raised, so nothing is held for a day

    @unit
    Scenario: The free budget figure is cached per organization for one minute
      Given an organization whose spend was read a moment ago for its standing
      When its standing is asked again
      Then the spend is not read a second time
      And a budget check or a hold reads the spend afresh

    @unit
    Scenario: The estimate tells a free organization what is left
      Given an organization with no paid plan that has spent 0.40 dollars
      When a run is estimated
      Then the estimate carries the price and sixty cents of free budget remaining

    @unit
    Scenario: The estimate tells a paid organization nothing about a free budget
      Given an organization on a paid plan
      When a run is estimated
      Then the estimate carries the price and no free budget figure

    @integration
    Scenario: The refusal reaches a REST caller as a 402 with its meta
      Given a free organization past the budget
      When a run is requested over REST
      Then the answer is 402 with code instant_eval_free_budget_exhausted
      And meta carries spentUsd and budgetUsd

  Rule: An organization can read what is left of its free allowance

    The Models Overview shows the figure to organization members, as the estimate already shows
    it to project members. It says nothing where no allowance bounds the organization. It counts
    what admission counts, the judge's spend total and every open hold, so it never shows money
    that other work already holds (ADR-174 decision 8).

    @unit
    Scenario: A free organization reads what is left of the allowance
      Given an organization with no paid plan that has spent 0.38 dollars
      When its free allowance is read
      Then the allowance is one dollar with 0.62 dollars remaining

    @unit
    Scenario: The allowance leaves out what open holds keep, as admission does
      Given a free organization that has spent 0.38 dollars while a run holds 0.50
      When its free allowance is read
      Then the allowance has 0.12 dollars remaining
      And a hold for more than that is refused and a hold for exactly that is taken
      And a hold released unspent is back in the allowance

    @unit
    Scenario: The allowance is read afresh
      Given a free organization whose spend was read a moment ago
      When a charge lands and its allowance is read
      Then the charge is counted, also when its row lands while the allowance is read

    @unit
    Scenario: A priced judge call refreshes the free allowance of its organization
      Given a page that shows the organization's free allowance is open
      When a judge call is priced for that organization
      Then the read of the allowance is hinted under that organization

    @unit
    Scenario: The allowance fails when the holds cannot be read
      Given a free organization whose holds cannot be read
      When its free allowance is read
      Then the read fails, rather than answering a figure that leaves the holds out

    @unit
    Scenario: What is left is never worded as more than is left
      Given a free organization that has spent 0.000007 dollars
      When what is left is put in words
      Then it reads "0.999 of 1.00 USD left", rounded down to a thousandth of a dollar
      And less than a thousandth left says so, and only an untouched allowance reads as whole

    @unit
    Scenario: The allowance names the three models it covers
      Given the allowance is held for hosted Instant, Evals and Judge calls, and never for PII calls
      When it is named on a page
      Then it reads "Free for Instant, Evals and Judge"

    @unit
    Scenario: A paid organization has no allowance to read
      Given an organization on a paid plan
      When its free allowance is read
      Then there is no allowance and the judge's spend is not read

    @unit
    Scenario: A deployment that does not bill Instant Evals has no allowance to read
      Given a deployment that does not bill Instant Evals
      When a free organization's allowance is read
      Then there is no allowance and the judge's spend is not read

  Rule: The price on the docs page is the price in the code

    @unit
    Scenario: The pricing page states the shipped rate
      Given the classifier's published rate and markup
      When the pricing page is read
      Then it states the customer price per million input tokens those two produce
