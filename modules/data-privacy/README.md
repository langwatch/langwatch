# data-privacy

Data privacy: per-scope rules and the PII redaction level a project runs at.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                                          |
| Subjects       | data-privacy                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser)                                                 |
| Api token      | `DataPrivacyApi` = `moduleApi<DataPrivacyApi>()("data-privacy")`, `contract/src/data-privacy.api.ts:354` (43 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                               |

## What data-privacy owns

| Kind                           | Name                                                                                                                                                                                                                                                                                                                                                      | Declared at                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Postgres table                 | `DataPrivacyPolicy`                                                                                                                                                                                                                                                                                                                                       | `process/src/repositories/prisma/prisma.data-privacy.repository.ts:19`                |
| Postgres table                 | `PiiRedactionSpendTotal`                                                                                                                                                                                                                                                                                                                                  | `process/src/repositories/prisma/prisma.pii-redaction-spend-total.repository.ts:15`   |
| Postgres table                 | `PiiRedactionUsageBilling`                                                                                                                                                                                                                                                                                                                                | `process/src/repositories/prisma/prisma.pii-redaction-usage-billing.repository.ts:15` |
| Postgres, accessed not claimed | `Department`, `Group`, `Organization`, `OrganizationUser`, `Project`, `Team`                                                                                                                                                                                                                                                                              | `process/src/repositories/prisma/prisma.data-privacy-directory.repository.ts:17`      |
| Stores required                |                                                                                                                                                                                                                                                                                                                                                           | `process/src/channels/http/http.data-privacy.channels.ts:24`                          |
| Stores required                | prisma, redis                                                                                                                                                                                                                                                                                                                                             | `process/src/repositories/live/live.data-privacy.repositories.ts:17`                  |
| Secrets                        | `googleApplicationCredentials` (GOOGLE_APPLICATION_CREDENTIALS), `requestIdKey` (API_KEY_PEPPER), `requestIdKeyFallback` (CREDENTIALS_SECRET), `requestIdKeyLastFallback` (NEXTAUTH_SECRET)                                                                                                                                                               | `process/src/app/data-privacy.app.ts:206`                                             |
| Config                         | `googleDlpDisabled` (LANGWATCH_DISABLE_GOOGLE_DLP), `enforcement` (LANGWATCH_DATA_PRIVACY_ENFORCEMENT), `nodeEnvironment` (NODE_ENV), `langevalsEndpoint` (LANGEVALS_ENDPOINT), `enablePresidio` (LANGWATCH_ENABLE_PRESIDIO), `piiRedactionModelEndpoint` (PII_REDACTION_MODEL_ENDPOINT), `isSaas` (IS_SAAS), `modelDataResidency` (MODEL_DATA_RESIDENCY) | `contract/src/data-privacy.config.ts:17`                                              |

Anything else data-privacy needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token             | Module                                                |
| --------------- | ----------------- | ----------------------------------------------------- |
| `billing`       | `BillingApi`      | [billing](../../enterprise/modules/billing/README.md) |
| `entitlements`  | `EntitlementApi`  | [entitlement](../entitlement/README.md)               |
| `featureFlags`  | `FeatureFlagApi`  | [feature-flag](../feature-flag/README.md)             |
| `organizations` | `OrganizationApi` | [organization](../organization/README.md)             |
| `permissions`   | `AuthzApi`        | [authz](../authz/README.md)                           |

## Who depends on data-privacy

[analytics](../analytics/README.md), [evaluation](../evaluation/README.md), [evaluator](../evaluator/README.md), [gateway](../gateway/README.md), [log](../log/README.md), [metric](../metric/README.md), [model-provider](../model-provider/README.md), [monitor](../monitor/README.md), [project](../project/README.md), [staff-access](../staff-access/README.md), [trace](../trace/README.md) (as a peer).

<!-- readme:generated:end -->

## PII redaction model

Strict PII analysis can go to the PII redaction model, for organizations with
the `release_pii_redaction_model_enabled` flag only, on a deployment that sets
`PII_REDACTION_MODEL_ENDPOINT`: the Lambda alias ARN (`arn:aws:lambda:...:live`) or an HTTP address.
Any problem with the model sends the batch to the check in this process, as for every other
organization. Where `ops_pii_presidio_fallback_enabled` is on and Presidio is set up, it goes to
Presidio, then Google DLP, instead: read "goes to Presidio" below as that check with the flag off.

- **Billing.** Every batch the model answers is priced at 0.00005 dollars per 100 characters and
  recorded once, as a `gateway_spend` row of request type `pii_redaction`; a fallback is never
  priced. Organizations with `release_pii_redaction_model_free` until one of their admins accepts the price, and every call on a self-hosted install
  (`IS_SAAS` unset, which runs the model itself), are recorded at zero. Billing
  reports the month on `langwatch_pii_redaction_usd` only once Stripe holds that meter
  ([ADR-201](../../dev/docs/adr/201-pii-redaction-model-call-is-metered.md),
  `specs/pii-redaction-billing.feature`).

- **Financing.** On Cloud, an organization with `release_pii_redaction_model_free` is financed:
  LangWatch pays the model until one of its admins changes a PII setting. That change is refused
  with `pii_financing_acceptance_required` until an organization admin accepts the price, which
  ends the financing for good (`PiiModelFinancing.endedAt`). Staff writes (`setPiiModelScope`,
  `setForScope`) do not ask, nor does an organization staff keep free (`setPiiModelKeptFree`).
  Once its unpriced calls cost LangWatch over 30 USD in a UTC month
  (`PII_FINANCING_MONTHLY_CAP_NANO_USD`), its Strict check stops until the 1st: neither the model
  nor Presidio reads a trace, each span is marked, and the texts are counted as `financing_capped`.
  The snapshot carries `stoppedUntil`, so the settings page says the check is stopped, until when and
  what is stored meanwhile.
  `release_pii_financing_cap_lifted` starts one organization's check again. Billing posts at most
  one notice at 20 USD and one at the cap to the plan-limit Slack channel: each is claimed before it
  is sent, so a crash in between loses it. Past the cap a rule that reads around patterns masks
  likely names in those stretches locally, which can miss one (ADR-278 decision 9). The cap counts
  the calls the model answered; a call that timed out, failed or came back malformed is not counted,
  so the cost can run a little over it. Unpriced evaluators, guardrails and API calls count too, but
  the cap never stops them. `WHILE_LANGWATCH_PAYS` in `pii-model-financing.rules.ts` decides what
  each use does (`specs/pii-model-financing.feature`).
  An acceptance no bill can charge is refused with `pii_financing_not_chargeable`, saves nothing and
  tells operators; `pii-acceptance-charge.service.ts` is the one place that decides it.

- **Checks need a payer.** `release_pii_checks_need_payer` (off by default) is the one switch. Off,
  PII evaluators, guardrails and `/v1/pii` run free for a financed organization and priced for any
  other. On, LangWatch pays for a financed organization's traces only, and every Cloud organization
  needs an accepted price that can be charged. Without one an evaluator or guardrail is skipped with
  a reason, so the guardrail lets the text through unchecked, and `/v1/pii` answers 402
  `pii_checks_not_paid`. On the free plan a financed organization's evaluators and guardrails stay
  skipped after an acceptance too (`plan_required`), while `/v1/pii` runs and is billed.
  `release_pii_checks_unpaid` exempts one organization: a financed one also runs `/v1/pii` with no
  accepted price. Self-hosted never asks (`specs/pii-checks-need-a-payer.feature`).

- **Settings page.** On LangWatch Cloud with the same flag, the Data Privacy page offers the
  organization Essential (included) or Strict (the model, with its price derived from the billed
  rate, or "Included for your organization" with `release_pii_redaction_model_free`), and the rule
  drawer shows what a level runs and stores. A pick writes only the PII level of the organization
  rule through `setForScope`; Strict at a price and replacing Custom ask first. The browser cannot
  see `PII_REDACTION_MODEL_ENDPOINT`, so the flag is the gate: on self-hosted the Helm chart forces
  it exactly when it sets the endpoint. Self-hosted, the model needs an Enterprise license as well:
  licensed with the flag, the page offers it as included with the license, as the ledger records
  it; licensed without the flag, the drawer says to ask for it to be turned on; unlicensed, the
  server keeps Strict on the check in this process and the drawer advertises the license
  (`specs/pii-redaction-level-picker.feature`, `specs/span-pii-redaction.feature`).

- **Strict only.** Only a batch whose effective PII level is `strict` can reach the model: the
  project's policy is `strict`, or it is `essential` and the request asks for `STRICT`. A custom
  level, even one that selects every analysis-service entity, and a batch whose policy could not
  be loaded stay on the check in this process, without reading the flag. The request's own level
  is not enough on its own: both of those send `STRICT` batches too.

- **Time cap.** A model call is aborted after 50 s (`PII_REDACTION_MODEL_TIMEOUT_MS`), then the
  batch goes to the check in this process, which has no time cap; only the timeout that opens the
  breaker (below) is tried once more first, so that check starts after 50 s, or 100 s when it was retried. With the Presidio
  fallback on, each request to Presidio gets its own 60 s: a batch of 8,000 characters or less that
  is not throttled reaches Google DLP after 110 s, or 160 s when it was retried. When the
  model is full (below), up to 2 minutes of waits are added, plus the time of each refused call,
  which the 2 minutes do not count. A longer one that splits has its own deadline (below).
  The abort cancels the invoke request; the function itself may run on until its own timeout.
- **Usage log.** Each batch routed to the model leaves one `PII redaction model call` log line
  with `organizationId`, `projectId`, `texts`, `characters`, `findings`, `outcome` (`ok`, or the
  fallback reason) and `durationMs`; an error adds its class name only. It never holds a text, a
  finding's value or an error message. Fallbacks are also counted by `reason` on
  `pii_redaction_model_fallbacks` (`too_long`, `timeout`, `throttled`, `error`, `breaker_open`,
  `busy`, `unplaceable`, `not_licensed`, `not_accepted`; `routing_error` when a routing flag,
  the split flag, the plan, the free list, the acceptance or the project could not be read;
  `level_unresolved` when a project with the model flag on had a policy
  that could not be resolved, so its batch was not sent to the model; that count is made on the side
  and never delays the batch). Each fallback also carries
  `size` (`8k_or_less`, `8k_to_32k`, `32k_to_110k`, `over_110k`, from the characters on its
  usage line) and, for `error` and `unplaceable`, a `detail`, also on the usage line:
  `function_error`, `http_4xx`, `http_5xx`, `result_error` (the model's own result said error),
  `malformed` (an answer the exchange could not read), `network` (the invoke or request never
  reached the service; an AWS service exception such as access denied counts by its status as
  `http_4xx` or `http_5xx`) or `other`; and `pre_json`, `pre_space` (a cut piece refused before any call),
  `schema`, `offsets`, `rebuild` (an answer that cannot be placed) or `no_masked`. A `busy` split
  batch shed before any call, as the batches before it leave it no time (below), has the detail `backlog`. The per-day
  tally (`PiiRedactionDailyOutcome`, read by the staff function `pii.redaction_fallbacks`)
  stores the detail joined to the reason, as `unplaceable-rebuild`, for every fallback whose
  organization is known, `routing_error` included; the size stays on the counter. The tally
  flushes once a minute and when data-privacy closes, waiting at most 5 s for that last write.
  A model call counts on
  `pii_checks` under `method="pii_redaction_model"`, and its duration and outcome go on
  `evaluation_duration_milliseconds` and `evaluation_status_counter` under
  `evaluator_type="pii_redaction_model"`, never under Presidio's `presidio/pii_detection`.
- **No change without the flag or the settings.** With neither setting, the model channel answers
  "not configured" and nothing new is read: no flag, no project, no request. With a setting but
  without the flag, the only new work is one flag read per batch and one project read per project
  per minute; the batch goes to Presidio as before and the model is never called.
- **Long batches.** A batch with more than 8,000 characters in all its texts
  (`PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS`) is too long for one call: the model's time grows
  with every character in it, so many short texts are as slow as one long one. Unless it is
  split, it skips the model and goes to Presidio, logged and counted as `too_long`.
- **Split batches.** Where the model is a Lambda function (`PII_REDACTION_MODEL_ENDPOINT` an ARN)
  and the organization has `release_pii_redaction_model_split_enabled`, a batch over 8,000
  characters is split, whatever its length: a text of 8,000 characters or less goes whole (up to
  4,000 shared with other whole texts, longer in a call of its own), and a longer text is cut into
  pieces of about 4,000 that overlap by 200, the answers merged by widest range (ADR-207). A cut
  inside a run with no whitespace (a long token, minified JSON) repeats 500: the next piece starts
  at the later of the run's start and 500 UTF-16 units back, so any whitespace-free value of up to
  501 across the cut is seen whole by one piece (ADR-207 v15). Where a next piece, after any cut,
  would be one the model could reshape, it starts up to 8 units later (after a hard cut, 492 to 500
  repeated); 200 back, as before, stays only as a defensive guard. A span gains at most one call per
  hard cut, and one span can gain more than the average: a whitespace-free span of 11,001 to 11,600
  characters goes from 3 calls to 4 (+33%), and about 44% of whitespace-free lengths from 8,000 to
  40,000 take one call more. Over long texts that averages about 8% more calls (up to 20% for some
  record lengths). All of it is for text seen for the first time: once its lines are held (below),
  only the new ones are sent. Split calls go to the same endpoint as single calls, each naming its
  context; what differs by context sits in one table, `MODEL_CALL_RULES`. A process runs eight split
  calls at once. Every call waits for a slot of its own, the oldest batch's first whatever its
  organization, so under more load than the process clears the first batches finish and only the
  last miss their deadline, and a newer batch never delays an older one (ADR-207 v14). A batch that
  cannot finish in its 15 minutes behind the batches before it, at 2.5 ms a character on eight slots
  with 15% to spare, goes to Presidio when it arrives, or at its first turn if the batches before it
  ran slower than that, as `busy` with the detail `backlog`, before any call is spent on it; a short
  batch behind a long backlog is shed so too. While other organizations have batches on the slots, a
  batch is shed the same way when it would not leave each organization holding less than its own
  would then hold room to catch up with it, by up to 100,000 characters each (as sent, overlaps
  included). The room kept is at most half of the backlog (85% of what the process clears in 15
  minutes) less what larger holders have, and nothing is kept for a larger holder, so the
  organizations the room is kept for can use it. An organization with no batch on the slots may
  always admit one that fits the backlog, however long, and an organization alone on the slots is
  not capped. The estimate is per process: throttles caused by other pods on the same model can
  still make an admitted batch run out of time. A piece that times out or is refused is sent again
  by itself, three tries in all; a throttle uses up none of them (below). A batch has 15 minutes
  (`PII_REDACTION_MODEL_SPAN_DEADLINE_MS`) for its waits and calls. It goes to Presidio whole when a
  piece uses up its tries, or at the deadline: `throttled` when a piece is still waiting for room,
  `breaker_open`, `busy` when no slot came free, or `timeout`. A piece that holds a backslash and
  would read as JSON on its own, a piece with a trimmed edge, or one whose findings do not rebuild
  the model's own masked text, sends the whole batch to Presidio as `unplaceable`. The batch is
  billed once on its characters. With a model reached over HTTP, or the flag off, it stays
  `too_long`; a split flag that cannot be read is `routing_error`.
- **Evaluator checks.** A PII evaluator or guardrail check is one model call up to 1,000 characters
  (`PII_EVALUATION_PIECE_CHARACTERS`). A longer one is cut into pieces of that size that overlap by
  200 and run at the same time, because a caller waits for it (ADR-213). Its calls are the `check`
  context of `MODEL_CALL_RULES`: 40 slots per process, at most 10 at once for one check, and a breaker
  of their own, so a guardrail never waits for a long trace span. A model reached over HTTP takes one
  request at a time, so there a check is one call up to 8,000 characters, then pieces of 4,000 one
  after another. A check is billed once on its characters, and never goes to Presidio.
- **Repeated lines.** Each text is read as lines, real or JSON-escaped. The model's answer for a
  line of 40 characters or more is kept in Redis for a day, keyed by an HMAC of its scope and text,
  and only lines with no kept answer are sent, neighbours together (ADR-207 decision 16). A system
  prompt repeated at any place in a later span costs no model call. Redaction markers already in a
  text are never masked again; base64, long hex runs and random tokens are never sent or masked.
  The span is still billed on all its characters, its usage line counts the texts held whole
  (outcome `held` when nothing was sent), and `pii_redaction_model_repeats_held` counts them.
- **A full model.** When Lambda throttles a single call (`TooManyRequestsException`), the model has
  no room right now. A redaction batch waits 1 to 2 s and is sent again, the wait doubling up to 15
  to 30 s, until it is answered or has waited 2 minutes in all (`SINGLE_CALL_RULES`); then it goes
  to Presidio as `throttled`. Other batches keep going to the model. A throttled piece of a split
  batch waits the same way (`SPLIT_RUN_RULES`), until it is answered or the batch's 15 minutes end.
  An evaluator check, or a piece of one, waits 250 to 500 ms, doubling up to 4 to 8 s, until it is
  answered or its caller's deadline passes; then the check fails as `timeout`.
- **Cool-down after timeouts.** When single model calls time out three times in a row, with no
  answer between them (a refusal in time counts as one), the process skips the model for 1 minute (`MODEL_CALL_RULES`), longer than
  the 50 s cap of the one try that follows. One slow call, such as a cold start of the model, does
  not open it: a timeout before the third goes to Presidio as `timeout` without a retry, since the
  aborted call may still run on the model. The third is retried as the breaker's probe, and no
  other batch tries the model while that retry is sent, even after throttle waits. While it
  is open, every routed batch of 8,000 characters or less with lines still to send goes straight to
  Presidio, logged and counted as `breaker_open`; a batch whose every line has a kept answer is
  cleared from them as `held`, with no call. Then
  one batch tries the model while the others still skip it; if it answers, the model is used
  again, if it times out, another cool-down starts, and if it is throttled, the next batch tries
  instead. A refusal or a bad answer does not start one: the model answered in time. The breaker
  is in memory and per process, not per organization: the model is one deployment for every
  organization, so a slow model costs each worker three 50 s timeouts to open the breaker and one
  50 s try per cool-down, not that many per organization. Batches already in flight when it opens
  still run to their own time cap.
  Over HTTP (`PII_REDACTION_MODEL_ENDPOINT`) a throttle cannot be told from other refusals, so it
  gets their one retry and no wait.
  Split calls have a breaker of their own, opened only by eight timeouts or throttles in a row, for 1 minute. A
  long batch that meets it open waits for the next probe within its 15 minutes. The pieces of evaluator
  checks have a third breaker, opened by eight timeouts and never by a throttle, also for 1 minute; a
  check that meets it open fails as `breaker_open`.
