# monitor

Monitors: the checks that run an evaluator over incoming traces, their definitions and whether one may run.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                        |
| Subjects       | monitor                                                                                                |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser) · [client](client)            |
| Api token      | `MonitorApi` = `moduleApi<MonitorApi>()("monitor")`, `contract/src/monitor.api.ts:224` (44 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                             |

## What monitor owns

| Kind            | Name                                            | Declared at                                                        |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| Postgres table  | `Monitor`                                       | `process/src/repositories/prisma/prisma.monitor.repository.ts:166` |
| Stores required |                                                 | `process/src/channels/monitor.channels.ts:12`                      |
| Stores required | prisma, redis                                   | `process/src/repositories/live/live.monitor.repositories.ts:9`     |
| Config          | `publicBaseUrl` (BASE_HOST), `isSaas` (IS_SAAS) | `contract/src/monitor.config.ts:5`                                 |

Anything else monitor needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name             | Token                 | Module                                        |
| ---------------- | --------------------- | --------------------------------------------- |
| `analytics`      | `AnalyticsApi`        | [analytics](../analytics/README.md)           |
| `evaluators`     | `EvaluatorApi`        | [evaluator](../evaluator/README.md)           |
| `featureFlags`   | `FeatureFlagApi`      | [feature-flag](../feature-flag/README.md)     |
| `modelProviders` | `ModelProviderApi`    | [model-provider](../model-provider/README.md) |
| `notifications`  | `NotificationService` | [notification](../notification/README.md)     |
| `permissions`    | `AuthzApi`            | [authz](../authz/README.md)                   |
| `privacy`        | `DataPrivacyApi`      | [data-privacy](../data-privacy/README.md)     |
| `projects`       | `ProjectApi`          | [project](../project/README.md)               |
| `users`          | `UserApi`             | [user](../user/README.md)                     |
| `workflows`      | `WorkflowApi`         | [workflow](../workflow/README.md)             |

## Who depends on monitor

[automation](../automation/README.md), [evaluation](../evaluation/README.md), [experiment](../experiment/README.md), [gateway](../gateway/README.md), [langy](../langy/README.md), [onboarding](../onboarding/README.md), [ops](../ops/README.md), [staff-access](../staff-access/README.md), [topic](../topic/README.md) (as a peer).

<!-- readme:generated:end -->
