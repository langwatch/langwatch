# @langwatch/enterprise-nurturing-process

The server half of [nurturing](../README.md). Product analytics and lifecycle messaging: nurturing learns from the owners' events, keeps its own copies, and alone talks to PostHog and Customer.io.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("nurturing").withRepositories(nurturingRepositories).withChannels(nurturingChannels).withApi(NurturingModule).withEventing(nurturingEventing).withEventing(nurturingProjectUsageEventing).withEventing(nurturingTraceWindowEndEventing).withEventing(nurturingEmailVerifiedSyncEventing).withMigrations(…)`, `src/nurturing.module.ts:48`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`NurturingApi`)

Nurturing learns from the owners' events (§9); an owner that pushes a fact calls this.

Peers call these through the token, declared at `../contract/src/nurturing-types.ts:304`; nothing else in this package is public.

#### `recordSignal`

Records the signal on nurturing's pipeline; its subscriber sends what main sent, once.

```typescript
recordSignal(signal: NurturingSignal): Promise<void>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

None: this module declares no tRPC router.

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `nurturing_email_verified_sync` (aggregate `global`)

Declared at `src/eventing/nurturing-email-verified-sync.pipeline.ts:31`.

| Kind            | Name                         | Handles                                                                                    | Declared at                                                 |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| process manager | `nurturingEmailVerifiedSync` | every 15 min (`EMAIL_VERIFIED_SYNC_INTERVAL_MS = 15 * 60 * 1000`); intents `sync` (outbox) | `src/eventing/nurturing-email-verified-sync.pipeline.ts:37` |

### Pipeline `nurturing_project_usage` (aggregate `nurturing_project_usage_view`)

Declared at `src/eventing/nurturing-project-usage.pipeline.ts:672`.

| Kind                 | Name                                                                                           | Handles                                                                                   | Declared at                                            |
| -------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| peer subscriber      | `firstTraceUsageSync`                                                                          | `lw.trace.first_trace_recorded` from [trace](../../../../modules/trace/README.md)         | `src/eventing/nurturing-project-usage.pipeline.ts:738` |
| peer subscriber      | `traceUsageSync`                                                                               | `lw.trace.trace_received` from [trace](../../../../modules/trace/README.md)               | `src/eventing/nurturing-project-usage.pipeline.ts:739` |
| peer subscriber      | `organizationCreatedSync`                                                                      | `lw.organization.created` from [organization](../../../../modules/organization/README.md) | `src/eventing/nurturing-project-usage.pipeline.ts:740` |
| peer map projection  | `≈ nurturingUserErasureMarksMap(virtualKeys)`                                                  | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:679` |
| peer map projection  | `≈ nurturingIdentityErasureMarksMap(virtualKeys)`                                              | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:680` |
| peer map projection  | `≈ nurturingVirtualKeysMap(virtualKeys)`                                                       | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:681` |
| peer map projection  | `≈ nurturingProjectPlacementsMap(copies)`                                                      | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:682` |
| peer map projection  | `≈ nurturingOrganizationCreationsMap(organizationsCreated)`                                    | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:683` |
| peer map projection  | `≈ nurturingOrganizationAdminsMap(admins)`                                                     | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:684` |
| peer map projection  | `≈ nurturingOrganizationMembersMap(members)`                                                   | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:685` |
| peer map projection  | `≈ nurturingAuthMembersMap(members)`                                                           | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:686` |
| peer map projection  | `≈ nurturingPersonalOwnersOfOrganizationMap(personalProjects)`                                 | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:687` |
| peer map projection  | `≈ nurturingPersonalOwnersOfProjectMap(personalProjects)`                                      | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:688` |
| peer map projection  | `≈ nurturingTracedProjectsOfTraceMap({ tracedProjects, logger })`                              | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:689` |
| peer map projection  | `≈ nurturingTracedProjectsOfProjectMap({ tracedProjects, logger })`                            | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:690` |
| peer map projection  | `≈ nurturingLastTracesMap(lastTraces)`                                                         | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:691` |
| peer map projection  | `≈ nurturingEvaluationDaysMap(sync ? evaluationDays : KEEP_NO_EVALUATION_DAYS)`                | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:692` |
| peer map projection  | `≈ nurturingEvaluationReportedDaysMap(sync ? evaluationDays : KEEP_NO_EVALUATION_DAYS)`        | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:695` |
| peer fold projection | `≈ nurturingTraceDaySpansFold(sync ? traceDays.forSource("spans") : KEEP_NO_TRACE_DAYS)`       | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:698` |
| peer fold projection | `≈ nurturingTraceDayFailuresFold(sync ? traceDays.forSource("failures") : KEEP_NO_TRACE_DAYS)` | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:701` |
| peer fold projection | `≈ nurturingOrganizationPlanFold(plans.store)`                                                 | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:705` |
| lane aliases         | `≈ [ ...ORGANIZATION_COPY_LANE_ALIASES, ...PERSONAL_AND_TRACED_PROJECT_LANE_ALIASES, ...NURT…` | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:708` |
| peer fold projection | `≈ nurturingProjectUsagePeerFold({ owner: "prompt", store })`                                  | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:720` |
| peer fold projection | `≈ nurturingProjectUsagePeerFold({ owner: "evaluator", store })`                               | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:724` |
| peer fold projection | `≈ nurturingProjectUsagePeerFold({ owner: "scenario", store })`                                | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:728` |
| peer fold projection | `≈ nurturingProjectUsagePeerFold({ owner: "simulation", store })`                              | –                                                                                         | `src/eventing/nurturing-project-usage.pipeline.ts:732` |

### Pipeline `nurturing_trace_window_end` (aggregate `global`)

Declared at `src/eventing/nurturing-trace-window-end.pipeline.ts:34`.

| Kind            | Name                      | Handles                                                                               | Declared at                                              |
| --------------- | ------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| process manager | `nurturingTraceWindowEnd` | every 1 h (`TRACE_WINDOW_END_INTERVAL_MS = 60 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/nurturing-trace-window-end.pipeline.ts:40` |

### Pipeline `nurturing` (aggregate `nurturing_signal`)

Declared at `src/eventing/nurturing.pipeline.ts:385`. Events: `nurturingSignalRecordedEventSchema`.

| Kind            | Name                            | Handles                                                                                                        | Declared at                              |
| --------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| command         | `recordSignal`                  | –                                                                                                              | `src/eventing/nurturing.pipeline.ts:803` |
| subscriber      | `deliverSignal`                 | `lw.nurturing.signal_recorded` from [nurturing](../README.md)                                                  | `src/eventing/nurturing.pipeline.ts:390` |
| peer subscriber | `guidedOnboardingRecorded`      | `lw.guided_onboarding.recorded` from [onboarding](../../../../modules/onboarding/README.md)                    | `src/eventing/nurturing.pipeline.ts:395` |
| peer subscriber | `onboardingVariantAssigned`     | `lw.guided_onboarding.variant_assigned` from [onboarding](../../../../modules/onboarding/README.md)            | `src/eventing/nurturing.pipeline.ts:403` |
| peer subscriber | `guidedOnboardingTurnFailed`    | `lw.langy_guided_onboarding.turn_failed` from [langy](../../../../modules/langy/README.md)                     | `src/eventing/nurturing.pipeline.ts:411` |
| peer subscriber | `usageReportReceived`           | `lw.saas.usage_report_received` from [saas](../../saas/README.md)                                              | `src/eventing/nurturing.pipeline.ts:416` |
| peer subscriber | `experimentRan`                 | `lw.experiment.ran` from [experiment](../../../../modules/experiment/README.md)                                | `src/eventing/nurturing.pipeline.ts:421` |
| peer subscriber | `evaluationRan`                 | `lw.evaluation.ran` from [evaluation](../../../../modules/evaluation/README.md)                                | `src/eventing/nurturing.pipeline.ts:429` |
| peer subscriber | `evaluationReported`            | `lw.evaluation.reported` from [evaluation](../../../../modules/evaluation/README.md)                           | `src/eventing/nurturing.pipeline.ts:437` |
| peer subscriber | `evaluationCompleted`           | `lw.evaluation.lifecycle_completed` from [evaluation](../../../../modules/evaluation/README.md)                | `src/eventing/nurturing.pipeline.ts:460` |
| peer subscriber | `subscriptionStarted`           | `lw.billing.subscription_started` from [billing](../../billing/README.md)                                      | `src/eventing/nurturing.pipeline.ts:472` |
| peer subscriber | `scenarioRunsThresholdReached`  | `lw.entitlement.scenario_runs_threshold_reached` from [entitlement](../../../../modules/entitlement/README.md) | `src/eventing/nurturing.pipeline.ts:480` |
| peer subscriber | `scenarioRunGraceEnded`         | `lw.entitlement.scenario_run_grace_ended` from [entitlement](../../../../modules/entitlement/README.md)        | `src/eventing/nurturing.pipeline.ts:488` |
| peer subscriber | `onlineEvaluationCapped`        | `lw.evaluation.online_evaluation_capped` from [evaluation](../../../../modules/evaluation/README.md)           | `src/eventing/nurturing.pipeline.ts:496` |
| peer subscriber | `piiChecksMaximumNoticed`       | `lw.data_privacy.pii_checks_maximum_noticed` from [data-privacy](../../../../modules/data-privacy/README.md)   | `src/eventing/nurturing.pipeline.ts:501` |
| peer subscriber | `creditsPurchased`              | `lw.billing.credits_purchased` from [billing](../../billing/README.md)                                         | `src/eventing/nurturing.pipeline.ts:509` |
| peer subscriber | `checkoutCompleted`             | `lw.billing.checkout_completed` from [billing](../../billing/README.md)                                        | `src/eventing/nurturing.pipeline.ts:517` |
| peer subscriber | `sessionStarted`                | `lw.auth.session_started` from [auth](../../../../modules/auth/README.md)                                      | `src/eventing/nurturing.pipeline.ts:525` |
| peer subscriber | `sessionRenewed`                | `lw.auth.session_renewed` from [auth](../../../../modules/auth/README.md)                                      | `src/eventing/nurturing.pipeline.ts:533` |
| peer subscriber | `ssoAutoAdded`                  | `lw.auth.sso_auto_added` from [auth](../../../../modules/auth/README.md)                                       | `src/eventing/nurturing.pipeline.ts:541` |
| peer subscriber | `organizationSignedUp`          | `lw.organization.signed_up` from [organization](../../../../modules/organization/README.md)                    | `src/eventing/nurturing.pipeline.ts:550` |
| peer subscriber | `userRegistered`                | `lw.user.registered` from [user](../../../../modules/user/README.md)                                           | `src/eventing/nurturing.pipeline.ts:558` |
| peer subscriber | `userCreated`                   | `lw.user.created` from [user](../../../../modules/user/README.md)                                              | `src/eventing/nurturing.pipeline.ts:567` |
| peer subscriber | `signUpAccepted`                | `lw.organization.sign_up_screening_accepted` from [organization](../../../../modules/organization/README.md)   | `src/eventing/nurturing.pipeline.ts:579` |
| peer subscriber | `authSignedUp`                  | `lw.auth.signed_up` from [auth](../../../../modules/auth/README.md)                                            | `src/eventing/nurturing.pipeline.ts:586` |
| peer subscriber | `membersInvited`                | `lw.organization.members_invited` from [organization](../../../../modules/organization/README.md)              | `src/eventing/nurturing.pipeline.ts:594` |
| peer subscriber | `inviteAccepted`                | `lw.organization.invite_accepted` from [organization](../../../../modules/organization/README.md)              | `src/eventing/nurturing.pipeline.ts:602` |
| peer subscriber | `memberRoleChanged`             | `lw.organization.member_role_changed` from [organization](../../../../modules/organization/README.md)          | `src/eventing/nurturing.pipeline.ts:611` |
| peer subscriber | `memberAdmitted`                | `lw.organization.member_admitted` from [organization](../../../../modules/organization/README.md)              | `src/eventing/nurturing.pipeline.ts:619` |
| peer subscriber | `integrationMethodChosen`       | `lw.organization.integration_method_chosen` from [organization](../../../../modules/organization/README.md)    | `src/eventing/nurturing.pipeline.ts:627` |
| peer subscriber | `promptCreated`                 | `lw.prompt.created` from [prompt](../../../../modules/prompt/README.md)                                        | `src/eventing/nurturing.pipeline.ts:635` |
| peer subscriber | `workflowCreated`               | `lw.workflow.created` from [workflow](../../../../modules/workflow/README.md)                                  | `src/eventing/nurturing.pipeline.ts:643` |
| peer subscriber | `scenarioCreated`               | `lw.scenario.created` from [scenario](../../../../modules/scenario/README.md)                                  | `src/eventing/nurturing.pipeline.ts:651` |
| peer subscriber | `scenarioRunSucceeded`          | `lw.simulation_run.finished` from [scenario](../../../../modules/scenario/README.md)                           | `src/eventing/nurturing.pipeline.ts:659` |
| peer subscriber | `simulationRunFinished`         | `lw.simulation_run.finished` from [scenario](../../../../modules/scenario/README.md)                           | `src/eventing/nurturing.pipeline.ts:671` |
| peer subscriber | `firstTraceRecorded`            | `lw.trace.first_trace_recorded` from [trace](../../../../modules/trace/README.md)                              | `src/eventing/nurturing.pipeline.ts:687` |
| peer subscriber | `traceReceived`                 | `lw.trace.trace_received` from [trace](../../../../modules/trace/README.md)                                    | `src/eventing/nurturing.pipeline.ts:699` |
| peer subscriber | `codingAgentSessionStored`      | `lw.coding_agent.session_stored` from [coding-agent](../../../../modules/coding-agent/README.md)               | `src/eventing/nurturing.pipeline.ts:714` |
| peer subscriber | `userErased`                    | `lw.user.erased` from [user](../../../../modules/user/README.md)                                               | `src/eventing/nurturing.pipeline.ts:728` |
| peer subscriber | `appPageOpened`                 | `lw.auth.app_page_opened` from [auth](../../../../modules/auth/README.md)                                      | `src/eventing/nurturing.pipeline.ts:733` |
| peer subscriber | `virtualKeyCreated`             | `lw.governance.vk_lifecycle` from [gateway](../../../../modules/gateway/README.md)                             | `src/eventing/nurturing.pipeline.ts:741` |
| peer subscriber | `keyBudgetThreshold`            | `lw.governance.budget_crossing` from [gateway](../../../../modules/gateway/README.md)                          | `src/eventing/nurturing.pipeline.ts:746` |
| peer subscriber | `keyFirstRequest`               | `lw.governance.vk_first_request` from [gateway](../../../../modules/gateway/README.md)                         | `src/eventing/nurturing.pipeline.ts:751` |
| peer subscriber | `gatewaySpendWithoutBudget`     | `lw.governance.unbudgeted_spend` from [gateway](../../../../modules/gateway/README.md)                         | `src/eventing/nurturing.pipeline.ts:757` |
| peer subscriber | `governanceSourceConnected`     | `lw.governance.ingestion_source_created` from [governance](../../governance/README.md)                         | `src/eventing/nurturing.pipeline.ts:762` |
| peer subscriber | `governanceSourceLive`          | `lw.governance.ingestion_source_went_live` from [governance](../../governance/README.md)                       | `src/eventing/nurturing.pipeline.ts:767` |
| peer subscriber | `langyFirstMessageSeen`         | `lw.langy_guided_onboarding.first_message_seen` from [langy](../../../../modules/langy/README.md)              | `src/eventing/nurturing.pipeline.ts:772` |
| peer subscriber | `insightFiled`                  | `lw.insight.filed` from [insight](../../../../modules/insight/README.md)                                       | `src/eventing/nurturing.pipeline.ts:780` |
| peer subscriber | `insightSeen`                   | `lw.insight.seen` from [insight](../../../../modules/insight/README.md)                                        | `src/eventing/nurturing.pipeline.ts:785` |
| peer subscriber | `insightArchived`               | `lw.insight.archived` from [insight](../../../../modules/insight/README.md)                                    | `src/eventing/nurturing.pipeline.ts:791` |
| peer subscriber | `insightKept`                   | `lw.insight.kept` from [insight](../../../../modules/insight/README.md)                                        | `src/eventing/nurturing.pipeline.ts:797` |
| lane aliases    | `≈ MAIN_NURTURING_LANE_ALIASES` | –                                                                                                              | `src/eventing/nurturing.pipeline.ts:804` |

## Configuration

| Kind   | Leaf                                     | Environment variable                                    | Declared at                              |
| ------ | ---------------------------------------- | ------------------------------------------------------- | ---------------------------------------- |
| secret | `–`                                      | `CUSTOMER_IO_API_KEY`                                   | `src/app/nurturing.app.ts:65`            |
| config | `customerIoRegion`                       | `CUSTOMER_IO_REGION`                                    | `../contract/src/nurturing.config.ts:33` |
| config | `customerIoBaseUrl`                      | `CUSTOMER_IO_BASE_URL`                                  | `../contract/src/nurturing.config.ts:35` |
| config | `posthogKey`                             | `POSTHOG_KEY`                                           | `../contract/src/nurturing.config.ts:36` |
| config | `posthogHost`                            | `POSTHOG_HOST`                                          | `../contract/src/nurturing.config.ts:37` |
| config | `emailVerifiedSync.enabled`              | `NURTURING_EMAIL_VERIFIED_SYNC`                         | `../contract/src/nurturing.config.ts:40` |
| config | `emailVerifiedSync.scope`                | `NURTURING_EMAIL_VERIFIED_SYNC_SCOPE`                   | `../contract/src/nurturing.config.ts:42` |
| config | `emailVerifiedSync.userIds`              | `NURTURING_EMAIL_VERIFIED_SYNC_USER_IDS`                | `../contract/src/nurturing.config.ts:47` |
| config | `emailVerifiedSync.maxPerRun`            | `NURTURING_EMAIL_VERIFIED_SYNC_MAX_PER_RUN`             | `../contract/src/nurturing.config.ts:49` |
| config | `emailVerifiedSync.laterRunsBeforeAlarm` | `NURTURING_EMAIL_VERIFIED_SYNC_LATER_RUNS_BEFORE_ALARM` | `../contract/src/nurturing.config.ts:54` |

<!-- readme:generated:end -->

## Switching on the email verified sync

Every 15 minutes the worker sets each person's `email_verified` on their existing Customer.io
profile from the `User` row (spec: `../specs/email-verified-sync.feature`). Each call is the Track
API's person update with `_update: true`, so Customer.io never creates a profile. A person whose
only sign-in is Microsoft and who is unconfirmed is sent no value. It ships off; switch it on in
stages, one deploy per stage, reading the values back in Customer.io before the next:

| Stage            | Settings                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. One account   | `NURTURING_EMAIL_VERIFIED_SYNC=on`, `NURTURING_EMAIL_VERIFIED_SYNC_USER_IDS=<one user id>`                                                   |
| 2. A small group | the same, with a comma list of at most 500 user ids                                                                                          |
| Before 3         | the alarm is proven live (a test refusal reaches #alerts) before the switch goes to everyone                                                 |
| 3. Everyone      | `NURTURING_EMAIL_VERIFIED_SYNC_SCOPE=everyone`; `NURTURING_EMAIL_VERIFIED_SYNC_MAX_PER_RUN` paces the walk (default 500 per run, at least 5) |
| Off              | unset `NURTURING_EMAIL_VERIFIED_SYNC` or set it to `off`                                                                                     |

`NURTURING_EMAIL_VERIFIED_SYNC_SCOPE` is `list` unless set to `everyone`. In `list`, no user ids
means nobody is sent, and the run's log line says so. In `everyone`, the user ids are ignored.

Stage 1 uses one test account: a real app account from a test sign-up, with the same id in
Customer.io, alone in its own organisation and younger than 21 days. During the test, no sign-in,
open app tab, traces or billing change for it: org usage, the hourly sweep and plan sync would
otherwise recreate the profile.

1. Before the run, `email_verified` is missing or different; after it, it equals the app's value.
2. "Delete forever" that profile only, in Customer.io (do not suppress: that blocks recreation and
   gives a false pass). Wait until `GET /v1/customers/{id}/attributes` returns 404, then let the
   next run go. Pass: still 404 and a `failed_attribute_change` activity for that id after the
   delete, which proves the job sent. If the profile is back, switch the job off and stop.

At stages 1 and 2, look for one `the email verified sync ran` log line from `langwatch:nurturing`
after each run: its `sent`, `skipped` and `refused` counts and `stopped` (`none`, `later`, `alarm`,
`out_of_time` or `error`) say what the run did. `sent` = requests Customer.io accepted; a person
Customer.io does not hold is not created.

After a run at each stage, read the values back yourself, before the next stage starts:

- Open each sent person in Customer.io (or GET their attributes from the App API, read only) and
  confirm `email_verified` equals the app's value. At stage 3, check a sample.
- Confirm no person was created (an id that was not in Customer.io is still absent) and no campaign
  started for them.
- At stage 1, this also proves the key works on the Track API: a 401 stops the run with the alarm.

If anything differs, switch the job off and stop.

In the `list` scope, each run sends just the listed people. In `everyone`, the first run starts a
walk over every
active account by last change, 100 a page, saving its place in Redis after each page. Once caught
up it follows new changes, and a week after a walk began it starts over, which catches changes that
left `updatedAt` alone.

When a send fails:

- A 4xx other than 401, 403, 408 and 429 refuses that one person: the run logs their user id and
  status (never the email address), skips them and goes on; the weekly pass tries them again.
- A 408, 429, 5xx or no answer stops the run with its place saved at the person before, so the next
  run starts at the failed person.
- Once `NURTURING_EMAIL_VERIFIED_SYNC_LATER_RUNS_BEFORE_ALARM` runs in a row (default 4, an
  hour) have stopped for `later`, that run and each one after it raises the alarm, counted under
  `stuck_on_later`.
- A 401 or 403, or five refusals in a row, stops the run with the alarm: an error line from
  `langwatch:nurturing` and `nurturing_email_verified_sync_failures_total` counted under
  `key_rejected` or `refusals_in_a_row`. After refusals in a row the place stays before them, even
  when they began on an earlier page.
- A stopped run is not retried: it completes, and the next 15-minute run resumes from the saved
  place. Only an unexpected failure (`stopped: error`, such as a database read that broke or a bug
  in a send) fails the run, and the outbox retries it.
- Without a Customer.io key the sync does not run at all, so it never counts a send that did not
  leave.

Known limits:

- A person sent `true` who becomes unconfirmed with Microsoft as their only sign-in is sent no
  value, so Customer.io keeps the stale `true`.
- New changes wait behind the weekly full pass: at the default pace, 100,000 users take about
  50 hours, so a fresh confirmation can read `false` for about two days.
- A stop for `later` keeps its place: if one person always gets a 5xx, or Customer.io stays
  unreachable, nobody behind them is sent until someone acts on the alarm.
- After a refusals-in-a-row alarm the place stays before those people, so the same five are retried
  each run and the alarm repeats until someone acts. That is on purpose: five refusals in a row more
  likely mean a bad payload or setting than bad people, and moving past would drop them silently.
- A user id list run has the same time budget as the walk (8 minutes) but saves no place: a run
  that stops `out_of_time` starts the list over, so its tail waits until Customer.io answers faster.
