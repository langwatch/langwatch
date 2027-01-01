# ADR-202: Ops agent access through passkey-approved, one-hour keys

**Date:** 2026-11-02

**Status:** Accepted

## Context

Operators answer production questions with standing database access (`tools/prod/pg.sh`,
`ch.sh`, kubectl exec). That access is broad, reads are not audited, and customers cannot see
it. Coding agents now do much of this work, and they follow instructions from whatever they read,
including trace content written by a customer's end users.

## Decision

We will give an operator's coding agent access only through the public REST API and the
`langwatch` CLI, approved per use:

- An operator with a passkey enrols an agent on `/ops/agents` and gets a 90-day requester key.
  The requester key can create approval requests, poll their status, redeem them and end its own
  sessions, and nothing else. Revoking the agent ends its live sessions and undecided requests.
- The agent asks for scopes, at most one organization and a reason, binding a PKCE S256
  challenge. A request lasts 10 minutes; a requester may make 15 an hour.
- Only the requester's owner can open the approval page. The page shows organization, scopes,
  reason, machine and IP. The WebAuthn challenge is the SHA-256 of exactly those fields plus the
  spend tick and expiry, verified with user verification required. `org:content` and
  `org:support` need the organization name typed, with or without spend.
- The agent redeems once with the verifier and its requester key, from the same address the
  request came from and the operator saw. A request or redeem with no address is refused. That
  address is pinned. The agent gets a 1-hour key with no refresh.
- Organization reach is an ownerless, system-managed, restricted API key: "LangWatch Staff Read"
  (`staff-reader`) or "LangWatch Support" (`staff-support`). The bags exclude credentials,
  members, SSO, roles, keys, billing and every delete or manage permission. Prompt text
  (`prompts:view`) is in the content bag. The support bag writes prompts and triggers too
  (amendment 2026-11-25). No
  impersonation and no fake user.
- Cross-organization reads are an allowlist on a separate `staff_access` door answering the new
  platform-tier permission `opsRead:view`, never `ops:view`.
- Every request by such a key passes a staff access gate in the REST runtime, bound by the
  `staff-access` module the way Langy binds its confirmation gate. The gate writes a trail row
  before the handler and refuses the request when that write fails. Writes also land in the
  customer's audit log with the approver and the reason.
- The gate fails closed. A route's kind comes from its declaration (`routeWrites`): GET, HEAD and
  OPTIONS are reads, and so is a POST declared `withoutAudit("read sent as a POST")`; every other
  route is a write, whatever permissions it asks.
- A write passes only when the session was approved with the spend tick, or when every
  permission it asks is in `STAFF_WRITES_WITHOUT_SPEND` (`datasets:create`, `datasets:update`).
  Otherwise it is refused with `staff_spend_not_approved`, including a write that asks no
  permission. A route with a confirmation (`.withConfirmation`) is always refused with
  `staff_write_not_allowed`, even with spend.
- A route that starts a run (`withoutAudit("run, not a change")`) must declare `.spends()` or
  `.withoutSpend("<reason>")`; the declaration throws otherwise. A `.spends()` route is refused
  without the spend tick.
- A route that serves customer content under a metadata permission declares `.servesContent()`
  and is refused with `staff_content_not_approved` unless the session has `org:content`.
- Every refusal of a staff key with a known session writes a trail row with its status and error
  code: the gate's own refusals, and those before it (door permission, scope, plan, second
  factor), which the runtime reports through `gate.refused`. An ops token's refusals are
  trailed too: one runtime reporter wraps the door and tells the `staff_access` door's `refused`,
  which writes one row for the session its token matched, with the answer sent, unless the
  service that refused it already finished its own row. A token that matches no row writes none.
  Trade-off: a refusal's row is written once, not retried or queued. The call is already refused,
  so a failed write is logged at error level and the refusal stands; retrying would only hold a
  refusal open while the trail store is down. An admitted call still fails closed without its row.
- LangWatchQL `eval()` functions are off for a staff key whose session has no spend approval.
  Public health probes treat a staff key as no key.
- An approval is claimed as `approving`, written to the customer's audit log, and only then
  confirmed as `approved`. An `approving` request is never redeemable, so a failed write or a
  crash leaves no approval without its row.
- Approval, revoke and natural expiry each write a customer audit row, naming the approver and,
  on a revoke, the operator who revoked. An end is marked audited only after its row is written;
  a scheduled sweep retries every end not yet written, including a key revoke that failed.
- Every enrolment, approval, redeem and agent revoke emails the other platform operators. The
  emails inform; they do not hold anything back.
- A kill switch ends every live session and undecided request, and answers how many ended and
  how many failed.
- The feature is off unless cloud ops and the `ops_agent_access_enabled` flag are both on.

## Rationale / Trade-offs

Impersonation was rejected: it is always one person's full reach, writes included, and
browser-only by design. A fake support member would count as a seat and hide who acted. An
API key already has hashing, expiry, grants, revocation and CLI support.

The approval is a signature over one request, not a fresher session, so it does not reopen the
no-step-up rule of `specs/identity/mfa-and-session-shape.feature`.

The `opsRead:view` answer for the `staff_access` door comes from the approved session row rather
than an authz grant, because authz platform grants are per person. Moving it into authz would let
platform grants name a key principal; that is a larger change left open.

The request, status, redeem and end routes use the `staff_access` door, which accepts only a
requester key or an ops token and nothing else. No other door accepts a requester key, so it
cannot reach any customer route.

## Consequences

- What a customer's audit log shows depends on the scope. `ops:read` reaches no single
  organization and writes no customer row. `org:metadata` and `org:content` write the approval and
  the end; their reads stay in our own trail, not in the customer's log. `org:support` also writes
  a `staffAccess.write` row for each change. The audit log page is an Enterprise feature, so other
  plans do not see these rows in the product. Those rows show the agent's network (an IPv4 /24 or
  an IPv6 /48), never its address; the exact address stays in our own trail.
- Spend control on run routes is enforced at declaration. Content control depends on routes
  declaring `.servesContent()`; a new content route under a metadata permission without it is
  open to an `org:metadata` key. `apps/api/src/__tests__/staff-metadata-routes.unit.test.ts`
  lists every read such a key reaches as content or metadata, so a new read fails until it is
  classed. LangWatchQL is content as a whole: its views carry captured inputs and judge
  explanations. A missed write is refused, not let through.
- Customer-facing creator fields on evaluators, monitors, datasets and triggers do not exist, so
  "LangWatch Support" shows in the audit log rather than on every object.
- The standing database paths are closed. AWS root keys were removed on 2026-11-10; production
  AWS access now goes through SSO or the Laze vault, and each use needs an approval. Production
  reads go through the staff access API or the audited ops functions. The
  `ops_agent_access_enabled` flag is on in production, and `org:content` and `org:support` are in
  use there since 2026-11-27.
- Break-glass access still needs only one approver. A second-person approval has its own
  follow-up issue.

## References

- Specs: `modules/staff-access/specs/`
- ADR-161 (impersonation scope), ADR-185 (docs session keys)

## Amendment 2026-11-25: ops functions, longer asks, withdraw

**Status:** Accepted

### Context

An `org:metadata` key reached every public read route the staff-reader bag allows. Nothing listed
which reads are useful or safe for an investigation, and the questions operators ask most ("are
traces arriving", "why does this evaluator fail", "is the org over its limit", "does this person
have an account") have no public route at all. Operators in meetings missed ten-minute asks, and
an agent that asked twice left two cards with no way to close one.

### Decision

- **Ops functions.** `STAFF_ACCESS_FUNCTIONS` in the staff-access contract is the registry of
  named investigation reads. Each has a title, a scope (`lookup`, `platform` or `org`), a strict
  Zod input and output, and the investigation it answers. Outputs carry ids, counts, states, codes
  and times only. A unit test walks every output schema and fails on a field name that reads as
  content or a secret.
- A request names the functions it wants (at most 12). The passkey signs the sorted list as part
  of `approvalChallengeOf`, and the approval page shows it. `lookup` and `platform` functions need
  `ops:read`; `org` functions need an organization scope and run against the approved
  organization only. No function input names an organization.
- **`org:metadata` is reached only through functions.** A session approved for `org:metadata`
  without `org:content` or `org:support` gets no organization key. It gets the ops token, and the
  ops token calls only the functions its approval signed, through
  `POST /api/staff-access/functions/:name` on the `staff_access` door. An unknown name is refused
  with `staff_function_unknown`, an unsigned one with `staff_function_not_approved`.
- **Support mode is the act-as-customer path.** `org:content` and `org:support` keep the
  organization key and reach the public REST API and the whole `langwatch` CLI in that one
  organization, under the gate rules above (spend tick, content routes, confirmations), prompt
  and trigger writes included. The function registry never narrows them.
- Every function list answer is a page: `{ items, total, truncated, nextCursor }`. The cursor is
  opaque keyset text over the sort key, never an offset. The `ops:read` organization listing
  takes the same shape.
- A function with a time range accepts at most 31 days, ending after it starts.
- Each call writes its trail row before it runs, with the function name and its input, and
  records the row count when it finishes.
- `GET /api/staff-access/functions` lists the registry to a requester key or an ops token, so the
  server, not the CLI build, decides what exists (`langwatch ops functions`).
- The `ops:read` usage answer names API keys by id and kind, never by their names.
- `org.evaluator_errors` answers an evaluator type only as one of the product's own words (a
  built-in type, `custom`, `workflow`, `code`) or `other`, and an evaluator id only when it is one
  of the project's monitors; any other id answers `other:` and a digest. A monitor's check type and
  an SDK evaluation's id can hold customer text. Trade-off: the digest is unsalted, so a caller who
  already holds the session and guesses a slug can confirm it; no text leaves.
- **Asks.** A request waits 2 hours for a decision. Its requester can withdraw it while it is
  undecided. The owner is emailed when a request arrives, through the same notice path as the
  other staff access emails. An owner who turned it on is also pushed in their browsers (ADR-167):
  the agent's name and nothing about the customer, gone when the request lapses. The push names no
  project, so its outbox row is the framework's own and never a customer's. The
  `langwatch ops access request` command answers at once with the request id; `--wait` polls, and
  `langwatch ops access redeem <id>` resumes later.

### Consequences

- A new investigation read is a new function: a spec scenario, an ids-and-counts operation on the
  owning module's `*Api`, a registry entry, and a deploy. The staff-access module never reads
  another module's tables.
- The content guard on outputs is name-based. Review still has to catch content under an
  innocent field name; the registry and the owner's operation are the real guard.
- Support mode writes everything the organization's own members could create or edit in its
  bag, prompts and triggers included: a prompt write can reach production and a trigger can send
  data out, so both rest on the operator's approval and the spend tick like every other write
  outside datasets. The only routes a staff key never reaches are those declared
  `.withConfirmation`, which remove or switch off a record. Every write stays audited as before.

## Amendment 2026-11-27: no webhooks for staff keys

A route that can point a delivery at a URL the caller names declares `.sendsToUrl({ when })`, and
the gate refuses a staff key whose request matches with `staff_webhook_not_allowed`, trailed like
every refusal: trigger create and update to a webhook are refused, email and Slack stay allowed. A
`.withConfirmation({ when })` route is refused only when its `when` holds for the request.

## Amendment 2026-12-01: trace functions over Tempo

**Status:** Accepted

### Context

The platform's own traces answer most "why is this slow" and "where did this request go"
questions, and reading them took a cloud key and a tunnel. Tempo takes no credentials inside the
cluster, so every guard is ours. Operators' agents know TraceQL, so a fixed set of filters would
lose most of what Tempo can answer. Logs are out: Loki refuses the application's pods on purpose. (The amendment of
2026-12-24 answers counts of listed messages without changing that.)

### Decision

- **`org.traces` and `platform.traces`** take TraceQL, a window of at most 24 hours, a trace limit
  and spans per trace, or one trace id. `platform.traces` also takes a TraceQL metrics query over at
  most 6 hours and reads tag names. The trail keeps the query as it was read and written again, cut
  at 4,000 characters, or none when it could not be read. An input its schema refuses leaves a trail
  row with the function's name and no input, for every ops function.
- **The channel is staff access's own.** Only these functions read Tempo, and the organization
  boundary comes from the approved session. On another module's `*Api` it would offer every peer
  a platform-wide trace read. `TEMPO_QUERY_ENDPOINT` names the store; unset, the functions answer
  `staff_traces_not_configured`. It is a scheme, a host and a port only. No input reaches the
  address and no redirect is followed.
- **The query is read, then written again.** A strict tokenizer and parser refuse anything they do
  not know, with the position: unknown stages, hints, escapes, comments that do not end. Tempo
  receives the query as we write it, never the caller's characters.
- **One allowlist for fields** covers conditions, `select()`, `by()` and metrics, unscoped and
  quoted names included. Status messages, events, `url.path` and everything that describes another
  span of the trace (root name, trace duration, parent attributes) are not on it.
  `= nil` and a sum over an attribute are refused too: Tempo answers only part of either.
- **A query compares only with what could be answered.** Text takes equality, and a literal must be
  a value its field can answer. A pattern is taken on `resource.service.name` only; it is matched
  against the closed list of services and sent as equalities. An organization or project id in a
  query must be the approved organization's, or on the platform one that exists.
- **Answers come from closed lists.** Span names, routes and error types are answered when our own
  code can write them: tRPC paths, REST and page routes, span names, error classes and error codes,
  generated from the installed declarations and the source into
  `trace-vocabulary.generated.json`. A test in the api fails when the list is out of date. A path is
  answered as the route template it fits. Anything else is withheld. A browser's spans are answered
  only with its own operation names, page routes, application error codes and HTTP statuses, and
  are marked `isVerified: false`. Metric labels go through the same lists, and an id in a label or a
  row must exist.
- **Two guards for an organization, each enough alone.** The server adds the organization's
  condition inside every selector: its own id and its project ids on server spans, and its project
  slugs as a whole first path segment on browser spans. Then it drops every returned span it cannot
  tie to the organization. Each tenant key, on the span and on its resource together, must hold
  exactly one text, and one id of another tenant drops the span. A browser span also needs a page
  path under one of the organization's slugs, without dot segments. A slug that is empty or the
  first segment of a page outside every project names no path. Spans are de-duplicated only after
  this check. Metrics and tag names are refused in organization scope, since their answers cannot
  be checked span by span.
- **Which spans are a browser's** is read from every attribute, not from the service name alone:
  the service, the SDK's language and the attributes only our pages write. The check also takes a
  mark a collector would write on its browser receiver's spans; no setting names one yet.
- **A trace by id in organization scope** is searched for first with the organization's condition,
  and read by id only when that search returned a span of its own. Every other case, a failing store
  included, answers the same as a trace that does not exist.
- **One odd span costs itself.** Each span and metric sample is read alone. One that cannot be read
  is left out and counted in `coverage.unreadableSpans`, for the organization's own spans only, and
  `coverage.capped` is taken from its own traces only.
- **Limits.** 8 MiB and 10 seconds per read, 100 traces, 100 spans each, 1,000 spans of one trace,
  200 rows a page, metric steps of at least 60 seconds, 6,000 characters of sent address. One query
  runs at a time for a session, whichever process takes it (read from the trail), and two in one
  api process; a query past either is refused with `staff_trace_busy`, not queued. A read stops when
  its caller goes away. A trace past the byte cap answers `staff_trace_too_large`. Only a trace read
  by id takes a 404 as absent. An empty answer past Tempo's 72 hours says so in `coverage.state`.

### Consequences

- A span that carries no organization or project id is never answered to an organization, even when
  it did that organization's work. This covers most framework spans and browser boot spans.
- Traces are sampled at 10% in production, so a missing trace proves nothing.
- A browser writes its own spans, and until a collector marks them, whether a span is a browser's is
  read from what it carries. Rows from a browser say `isVerified: false`, and nothing decides on
  them.
- An archived project's browser spans are not answered. A project that changed its slug leaves the
  old one free to be taken, and spans written under it before are then answered to the new holder
  until Tempo's 72 hours pass.
- A span name, route or error class our own code stops writing is withheld from the next release on,
  also on spans stored before.
- An organization with more than 100 projects, or whose condition makes the address too long, names
  one `projectId` per call.
- Reads of one trace hold the whole trace in memory, up to the byte cap, before spans are dropped.
- A change to Tempo's TraceQL reaches callers only when the parser learns it.
- The tests run against an HTTP fake that evaluates the sent TraceQL. The parity test holds that fake
  to a real Tempo; it needs one, so it does not run in CI. It was last run against Tempo 2.10.10.

## Amendment 2026-12-02: fleet scans read a bounded page

**Status:** Accepted

`orgs.seat_overage` and `scenarios.runs_by_org` checked every organization on every call, then
cut the page: one call at 30,000 organizations held the request for three minutes, and every next
page paid the walk again.

- A fleet scan checks one page of 500 organization ids after its cursor, in the store's order of
  ids, and answers the matches among them. A page can be short or empty. `truncated` means the
  scan has not finished; `nextCursor` names the last organization counted, so a match later in
  the same batch of eight is read on the next call.
- On these functions `total` counts the page, not the install: an install-wide count is the walk
  this removes.
- A scan's cursor is tagged as one, so a cursor handed out before this change is refused with
  `staff_function_bad_cursor` and the agent starts again, instead of resuming in another order.
- An organization created during a walk can sort before the cursor and be missed: a walk is a
  view of the organizations that existed when it began.

Trade-off: an agent reads more pages, and `total` no longer says how many match in all. A count
of every match would need a query each owning module answers over every organization, which
neither has.

## Amendment 2026-12-04: allowlisted counter rates

**Status:** Accepted

### Context

The agent that keeps the PII redaction alerts in step needs to see how often the PII model's
counters moved, and to find Grafana rules no file in code manages. Both took a cloud key or a
browser session.

### Decision

- **`platform.metric_rate`** takes one counter from a closed list, a window of 5 minutes to 7 days,
  a step of at least 60 seconds and at most 1,000 points. The module writes the only query shape,
  `sum by (<label>) (rate(<counter>[<range>]))`, where each counter has one label: fallbacks and
  model failures by `reason`, pressure by `kind`. The `rate()` range is the step, at least 5
  minutes. No caller text reaches Prometheus, and the input takes no organization, project or label.
- **Answers are checked too.** A series carrying any label besides its one label is withheld and
  counted; a label value that is not a plain lower-case word reads as `other`.
- **The channel is staff access's own**, like the trace channel: `PROMETHEUS_QUERY_ENDPOINT`, a
  scheme, a host and a port only. Unset, the function answers `staff_observability_not_configured`.
  No redirect is followed. 8 MiB and 10 seconds per read; failures answer
  `staff_observability_store_unavailable` with a reason, never the store's words.
- **Alert rules are not an ops function.** A Grafana token that reads rules also queries every
  datasource, so the app holds none. The grafana-sync workflow, which already holds Grafana access
  in CI, publishes each rule's uid, title, folder, group, paused state and last change as the
  `grafana-alert-rules` artifact, and agents read it with `gh`.

### Consequences

- A counter or label added to the list is a code change and a deploy.
- The alert rule list is as fresh as the last grafana-sync run on main, at most a day old.

## Amendment 2026-12-09: allowlisted histograms in metric_rate

**Status:** Accepted

### Context

The PII model rollout needs to know how long model calls wait for a slot, typical and longest,
and how long a PII check takes. Both are histograms, which `platform.metric_rate` could not read.

### Decision

- **The allowlist names a kind per series.** Counters keep their one label and query shape.
  Histograms: `pii_redaction_model_slot_wait_milliseconds` by `context` and `outcome`, and
  `evaluation_duration_milliseconds` by `evaluator_type`, kept to `pii_redaction_model` and
  `presidio/pii_detection` by a fixed matcher.
- **A histogram answers four fixed queries**, each grouped by its labels: the count,
  `sum by (<labels>) (increase(<m>_count[<range>]))`, and `histogram_quantile` at 0.5, 0.99
  and 1 over `sum by (le, <labels>) (rate(<m>_bucket[<range>]))`. The quantile at 1 is the upper
  bound of the bucket the slowest observation fell in; a histogram holds no true maximum.
- **The answer says its kind.** A histogram series carries `count`, `p50Ms`, `p99Ms` and
  `maxBucketMs`, one per time, null where a step saw no observation. Label values are joined by
  `/`; the matcher's own values are kept as they are, anything else not a plain word reads `other`.

### Consequences

- Counter answers gain `kind: "counter"` and are otherwise unchanged.
- A histogram read is four Prometheus queries.

## Amendment 2026-12-10: write functions

**Status:** Accepted

### Context

A growth agent with a staff session needs to mail a LangWatch staff user a test weekly digest of
their own organization. Every ops function read, and the only test path, `POST
/api/digest/owner-tests`, takes the deployment ops key and mails only `DIGEST_OWNER_EMAIL`.

### Decision

- **A function entry may say `writes: true`.** A writing function is org scope and is reached
  only by an `org:support` approval, the mode already approved as acting for the customer with
  the organization's name typed. `org:metadata`, `org:content`, `ops:read` and `ops:lease` never
  reach it.
- **The audit row comes first.** After the input parses and before the function runs, the call
  writes a `staffAccess.write` row in the organization's audit log naming the principal, the
  approver, the reason and the function. If that write fails the call answers
  `staff_access_audit_unavailable` and nothing runs. The trail row is written as for every call.
- **`digest.send_test`** is the first. It mails one active member of the approved organization,
  named by user id or by their account's address, test digests at that account's address, one
  per template. The digest module refuses anyone who is not a member (`digest_member_not_found`),
  records no send, tags the subject as a test and allows five calls an hour per organization
  (`digest_member_tests_rate_limited`). The input has no field naming where to mail.

### Consequences

- A new write function is a contract entry with `writes: true` and nothing more on the access
  side; what it may change is decided by the owning module's operation.
- Turning a product release flag on for one organization stays with the `platform:feature-flag-rule`
  scope (ADR-222), not with a write function.

## Amendment 2026-12-23: a failure's wording from a closed list

**Status:** Accepted

### Context

`upgrade.step_failures` answers an error code and never the text. The ledger stores only an
error's message, so most database failures read as `other`, and finding the cause took the
Upgrades page or the database. The text cannot leave as stored: a database error can quote a
statement or a row.

### Decision

- **`upgrade.steps`** answers every step of the upgrade ledger, through ops' own `*Api`, with
  `ops:read`: its state, attempts, times, checkpoint counts, error, failed schema targets, and the
  tenants it held, parked or skipped.
- **The message is rebuilt from a closed list of words**, not masked: the words our steps and the
  databases use to explain a failure, our registered error codes and classes, tenant ids at the
  exact length we mint, and counts next to a unit. Any other word reads as an ellipsis and is
  counted in `withheldWords`.
- **Reading stops at the first quoted value, statement or row**, and all after it is withheld. Where
  a value's own quotes end cannot be told, so none is parsed; only a quoted tenant id, a
  database's own name, or Prisma's own call and code is read past. The statement goose prints is
  skipped, since goose escapes the quotes in it, and so are Prisma's lines that name the database and
  the migration. At most the first 20,000 characters are read.
- **Two other numbers are kept**: a database's code as it is printed (`Code: 241.` at the start or
  before `DB::Exception`, `code: 241, message:`, Prisma's `Database error code: 42P07`), and a
  three-digit status after `HTTP`, `HTTP status` or `status code`.
- **The error code is a registered one**, `targets_failed` or `step_not_declared`, else `other`, in
  `upgrade.step_failures` too.
- **Database codes are answered apart**, with their engine: `clickhouse_241`, `prisma_P2028`,
  `postgres_40001`.
- **The registry declares it.** No function output may name a message; `upgrade.steps` is the one
  function declared `cleanedErrors`, which allows the field `error.message` and nothing else.
- **A checkpoint is answered as numbers.** A report's top-level whole numbers and the lengths of its
  lists leave; row keys, cursors and nested values do not.

### Consequences

- A step whose error uses a word outside the list answers a message with a gap. Adding the word is a
  one-line change to `staff-access-upgrade-text.rules.ts`.
- Table and column names are withheld, since a step's id already says what it works on.
- A cause written after a quoted value is not answered; the database code before it still is. Five
  endings Postgres writes after a name are answered: `does not exist`, `already exists`,
  `contains null values`, `violates not-null constraint` and `No space left on device`.
- A code is answered only when the stored text holds it. The TypeScript ClickHouse client and the
  Postgres driver keep theirs out of the error's message, so a step that fails through them answers
  its wording and no code.

## Amendment 2026-12-24: log counts

**Status:** Accepted

### Context

Some questions only the logs answer: when the workers kept stored events for re-drive, how often,
and for which project. Counters do not name a project and answer nothing about the time before
they were added. The amendment of 2026-12-01 left logs out, because a log line can hold customer
text and the log store stays closed to the application.

### Decision

- **The application still cannot query the log store.** It asks a small log reader, a separate
  service, which answers one question: how many records of one listed message there are per bucket
  and field. The reader holds the texts and builds the query. The application sends ids and times,
  so no caller and no code in the application can write a log query.
- **`platform.logs` and `org.logs` take a message from a closed list** of 25
  (`modules/staff-access/contract/src/staff-access-log-messages.ts`): hand-offs between the event
  log and its projections, queue groups that stop, upgrade steps, evaluations and gateway
  fallbacks. The reader and the contract each hold the list, and a message is answered once both do.
  A test finds every text word for word in the file that logs it.
- **An answer is counts per group and bucket.** A group is named by at most three listed fields:
  project, service, level, and names from our own code such as a projection, a queue or a reason.
  A value that is not an id or a code reads `other`. Both sides check this. No line, error text,
  address or customer content is ever in an answer.
- **`org.logs` sends the approved organization's id and project ids** and leaves out any group of
  another project from the answer. It takes only messages whose records name a project.
- **An answer has no next page.** Counts can grow between two reads, and a page would then skip a
  group. It says `truncated`, and the caller asks again with a higher limit, up to 500 groups. The
  reader answers every group or refuses the read, so the totals are complete either way.
- **A range is at most 7 days of the last 90**, in buckets of 5 minutes, an hour or a day. A
  session has one log read at a time and a process two. The approval, the lease, the trail row and
  the refusals are those of the trace functions.
- **The two sides may be of different versions.** Without `LOG_READER_ENDPOINT` and
  `LOG_READER_TOKEN_FILE` the functions refuse `staff_observability_not_configured`. A reader
  without the route refuses as `unsupported`, and one that does not know a message as `refused`.

Two alternatives were rejected. Opening the log store to the application gives whoever controls
the application every line. Counters alone name no project and hold no past.

### Consequences

- A new message is an entry here and one in the log reader, reviewed in both.
- Records written before this change lack the project on some messages (hand-offs that failed to
  reach a queue, hand-off lanes, dead-lettered jobs and blocked groups), so they count under `unset`
  in `platform.logs` and are missing from `org.logs`.
- A deployment without a log reader, such as a self-hosted one, loses nothing else.

## Amendment 2026-12-24: missed hand-offs and projection rebuilds in metric_rate

**Status:** Accepted

### Context

One history read ran about a million times a day on the shared ClickHouse. Finding out which
projection asked for it took traces, which are sampled and kept 72 hours: the counter of refused
hand-offs named no lane, no counter covered rebuilds, and neither was on the allowlist.

### Decision

- **Three counters join the allowlist.** `es_handoff_total` by `pipeline_name`, `lane_name`,
  `reason` and `outcome`; `es_projection_rebuild_total` by `projection_name` and `reason`;
  `es_fold_refold_on_miss_total` by `projection_name` and `outcome`. None carries a tenant.
- **A counter may have several labels**, in the one query shape and joined by `/` as a
  histogram's are.
- **A label may hold code names.** Projections, process managers and commands are named in camel
  case, which the plain-word rule reads as `other`. A label the allowlist lists under
  `codeNames` also answers letters and digits only, up to 60, with an optional `pm:` prefix;
  after `pm:`, also lower-case words joined by `_`.

### Consequences

- `es_handoff_total` counts missed events and `es_projection_rebuild_total` counts rebuilds
  started: one covers a backlog of missed events, so the second is usually far lower. A rebuild may
  read its history in many pages, or again when it is incomplete, so it is no count of queries.
- Hand-offs counted before this change carry no lane or reason, so those parts read `unset`.
- The counters say which projection and why, not which project: that stays with `platform.traces`.

## Amendment 2026-12-27: proof that nothing calls langevals

**Status:** Accepted

### Context

langevals is removed only after production ran for hours without one call to it.
`evaluators.platform_usage` counts runs per evaluator type, and one type may run on langevals or in
LangWatch, so it can't show that. It also leaves out experiments, guardrails and topic clustering.

### Decision

- **`langevals_requests_total` joins the allowlist**, by `kind` (`evaluation`,
  `topic_clustering_batch`, `topic_clustering_incremental`) and `evaluator`, the evaluator's id
  with `_` for `/`. The evaluation module counts each request as it leaves, retries included; one
  refused as too large is not counted.
- **Each kind and each evaluator reports 0 from boot.** An evaluation counts under its own
  evaluator, never under `none`, so the kind is unused only when all its evaluators are at 0. A
  missing series was not counted, so it proves no absence.
- **`pii_presidio_calls_total` joins it too**, by `level`: Presidio runs inside langevals.

### Consequences

- langevals is unused over a window when every series of all three kinds answers 0 at every step,
  and `pii_presidio_calls_total` answers 0 or no series.
- Ask for a window that is a whole number of steps: a rest at its end is not read. The rates sum
  over the pods Prometheus scraped, so check that every app and worker pod was scraped meanwhile.
- The counters cover LangWatch's own processes. Someone calling a self-hosted langevals directly is
  not counted.

## Amendment 2026-12-27: which projects drop content and what is stored that still holds it

**Status:** Accepted

### Context

A project can choose to drop content before it is stored. Logs, metric points and Claude Code's own
span fields did not follow that choice at first, so their text was stored all the same. Staff need
to know which projects that touched and how much is stored, before anyone decides what to do about
it, without reading any of it.

### Decision

- **`privacy.drop_rules_with_logs` answers it in one platform function**, so under `ops:read`. A
  project is listed only when its rules drop something.
- **Settings:** the dropped categories, and per rule its level, its categories and its created and
  updated times. A custom pattern can name a person's own attribute, so patterns are only counted.
- **Four kinds, counted apart:** coding agent log records, log records of other apps, metric points,
  and Claude Code spans under Claude Code's own field names. Each has a count and an oldest date per
  project, summed per organization and over the page in `totals`.
- **The rule that decides is the one that drops at ingest.** data-privacy names the fields and
  judges each scope, name and set of fields; log, metric and trace each count their own table.
- **No text is read:** `AttributeKeys`, `PointAttributeKeys` and the key columns of the span maps hold
  field names alone. Where a log's body is itself the message, its type says whether there is one.
- **Bounds:** a read covers one project's records dated from its first drop rule on, so only those weekly
  partitions are read; two threads and 25 seconds per read, without `FINAL`. At most four projects
  are counted at once over a whole call, and only for the organizations the page answers.
- **An organization's projects stop at 200**, most records first. Naming the organization reads only
  that one, and `limit` and `cursor` then page its projects by id, so a count that grows meanwhile
  hides none. Each of those pages repeats the counts over all of them.
- **Ids only:** no organization, project or person is named, though a project id can contain the
  project's name.

### Consequences

- A rule keeps no history, so its dates do not say when it began to drop: a rule first written for
  another setting is older than that. `recordsSinceChange` counts from the last change of any of the
  project's drop rules, so those were stored while every listed rule stood as it is now.
- Not counted: what custom patterns drop, text in a coding agent log's body, attributes of the
  resource or scope, a metric's metadata and exemplars, records dated before the first drop rule,
  content under the general GenAI names on spans and on span links, the older `stored_log_records`
  table, and the copies in the event log. Nor what only the text or an attribute's value would show:
  part of a field that mostly holds another category (system turns or tool calls in a conversation,
  answers in a raw request), text nested inside another attribute, and a log record that only its
  second event name marks as content. The description and every answer name them all, so a 0 is not
  read as nothing stored.
- Codex names a record after a place in its source code, and the name that says what it holds is an
  attribute, whose value is not read. Such a record counts for any content field it has, so the count
  can be too high when a rule drops only some categories.
- A log record that carries `langwatch.privacy.dropped` is left out, as the drop already ran on it: a
  value it only shortened keeps its name and would count. One that holds a category dropped later is
  left out as well, and the list says so.
- A kind that cannot be read answers null and its project counts in `projectsUnread`. A project with
  more than 5,000 groups of logs or metrics is one of those, as a cut sum would be wrong.
- Each dropping project costs three queries; a call checks 500 organizations.

## Amendment 2026-12-29: how long stored rows are kept, beside the setting

### Context

Every stored row carries the days it is kept, stamped when it was written, and ClickHouse deletes it
on that stamp. A project's setting can say something else, and staff could not count the rows where
the two differ without reading the servers directly.

### Decision

- **`platform.stored_retention`** answers, per project and table, the days its rows are stamped with,
  the days the setting asks for, row counts, how many rows are past their date and the oldest stored
  day. By default it answers only the tables that hold rows on fewer days than the setting or lost
  days already; `show` asks for rows on more days, every difference, or every table.
- **`gone` names what already left too early:** the days inside the setting on which the usage meter
  (`billable_events`, 13 months) counted events of the table's kind and the table holds no row.
- **data-retention counts**, on whichever ClickHouse server holds the project. It asks the server
  which tables have a retention column, so a table missing from the retention table list is counted
  too, and marked, as is a table where no rule deletes rows.
- **A page of projects per call:** 100 by default, at most 200, archived projects included. A read is
  one table for at most 100 projects, three at a time, on four threads and at most 25 seconds. One
  that stops at its limit is asked again for ten projects, for one, then for one partition at a time.
- **A call reads stored rows, settings and the meter for at most 20 seconds**, counted from its start,
  and names what it did not reach in `unread`. The cursor is answered all the same; ask for the unread
  projects again, fewer at a time.
- **Days, dates and counts only:** no text and no row id. A project id can contain the project's name.

### Consequences

- Every partition of every table is read for the asked projects, because the rows about to expire sit
  in the oldest ones.
- `maxMissingDays` is an upper bound: a project that sent nothing on those days lost nothing. It counts
  from the project's creation when that is later than the first day the setting covers.
- `gone` names days to check, not proof. A day that kept one row counts as kept. A day counts as gone
  though its rows may be stored when its events all started two days or more before they arrived,
  when they were new events on a trace or run that started that much earlier, or when its evaluations
  were written again later (that table is dated by its last write). Only the trace, span, evaluation,
  scenario run and experiment run tables are followed. It reads the setting as it is now, so days
  that rightly left under an earlier, shorter setting count too, as do days whose traces were deleted
  on request or sent with an older date. A self-hosted install has no meter, so it answers no gone day.
- Rows of a project whose record is gone are not counted: no setting is left to compare them with.
- An id index is compared with the setting of the table it indexes. Its rows are counted as stored, before
  parts merge, so a trace can count more than once, and they rightly stay longer after a shorter apply:
  an index row is never lowered. The daily drift check leaves the id indexes out for that reason.
- A table that could not be read whole for a project is named in `unread`, and none of that project's
  rows in it are counted.

## Amendment 2026-12-30: how each organization's Azure and Vertex AI rows are connected

### Context

An Azure OpenAI row can save the resource's own address, the address of the organization's own
gateway, or both, and a Vertex AI row saves a location. Staff could read provider rows for one
approved organization at a time, without how they are connected, because a row's settings are
encrypted.

### Decision

- **`orgs.model_provider_connections`** answers, for each organization that has an Azure or Vertex AI
  row, its id, slug, plan and whether it pays; for each Azure row which of the two addresses it saves
  and whether an active virtual key uses it; for each Vertex AI row its region.
- **model-provider decrypts and answers facts.** The settings do not leave it: an address is a yes or
  no, judged as a model call judges a saved value. A region leaves only when it has the closed shape of
  a Google Cloud region name or is `global`, `us` or `eu`; any other text is answered as `invalid`.
- **gateway answers which rows live keys use**, from the same chain resolution a key's config ships.
  Keys that route alike are resolved once. One read checks at most 1,000 live keys of an organization.
- **Two more answers are a yes or no.** `modelDenyRuleSet`: a routing policy of the organization has a
  deny rule on models, read through enterprise-gateway's `listRoutingPolicies`. `deploymentNameDiffers`:
  an Azure row maps a model to a deployment with another name. Both are also filters, applied before
  an organization's keys and plan are read. No rule and no deployment name is answered.
- **`ops:read` only**, a page of 50 organizations by default and at most 200, on a cursor.

### Consequences

- A row whose settings cannot be decrypted is answered with `readable: false` and nulls.
- `usedByActiveKey` is null when no checked key uses the row and not every live key was checked.
- `deploymentNameDiffers` reads the row's `deploymentMapping` alone, not the deployment names an Azure row
  saves for decision models.
- Only what the row saves counts. An address the deployment's own settings supply does not.
- A row that is switched off is still answered, with `enabled: false`, and no key uses it.
