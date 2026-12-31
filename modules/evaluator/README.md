# evaluator

Evaluators: their definitions, and executing them as code or native checks with the settings a run resolves.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| Classification | core (`modules/catalogue.json`)                                                                                |
| Subjects       | evaluator                                                                                                      |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser) · [client](client)                    |
| Api token      | `EvaluatorApi` = `moduleApi<EvaluatorApi>()("evaluator")`, `contract/src/evaluator.api.ts:434` (58 operations) |
| Other token    | `EvaluatorBrowserApi`, `process/src/transport/evaluator.trpc.ts:35`                                            |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                     |

## What evaluator owns

| Kind            | Name                                            | Declared at                                                          |
| --------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| Postgres table  | `Evaluator`                                     | `process/src/repositories/prisma/prisma.evaluator.repository.ts:225` |
| Postgres table  | `EvaluatorVersion`                              | `process/src/repositories/prisma/prisma.evaluator.repository.ts:225` |
| Postgres table  | `EvaluatorVersionLabel`                         | `process/src/repositories/prisma/prisma.evaluator.repository.ts:225` |
| Stores required |                                                 | `process/src/channels/evaluator.channels.ts:21`                      |
| Secrets         | `openAi` (OPENAI_API_KEY)                       | `process/src/app/evaluator.app.ts:213`                               |
| Config          | `publicBaseUrl` (BASE_HOST), `isSaas` (IS_SAAS) | `contract/src/evaluator.config.ts:7`                                 |

Anything else evaluator needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name             | Token              | Module                                        |
| ---------------- | ------------------ | --------------------------------------------- |
| `auditLog`       | `AuditLogApi`      | [audit-log](../audit-log/README.md)           |
| `flags`          | `FeatureFlagApi`   | [feature-flag](../feature-flag/README.md)     |
| `modelProviders` | `ModelProviderApi` | [model-provider](../model-provider/README.md) |
| `permissions`    | `AuthzApi`         | [authz](../authz/README.md)                   |
| `plans`          | `EntitlementApi`   | [entitlement](../entitlement/README.md)       |
| `privacy`        | `DataPrivacyApi`   | [data-privacy](../data-privacy/README.md)     |
| `projects`       | `ProjectApi`       | [project](../project/README.md)               |
| `users`          | `UserApi`          | [user](../user/README.md)                     |
| `workflows`      | `WorkflowApi`      | [workflow](../workflow/README.md)             |

## Who depends on evaluator

[automation](../automation/README.md), [evaluation](../evaluation/README.md), [experiment](../experiment/README.md), [gateway](../gateway/README.md), [langy](../langy/README.md), [monitor](../monitor/README.md), [ops](../ops/README.md), [scenario](../scenario/README.md), [staff-access](../staff-access/README.md), [suite](../suite/README.md), [topic](../topic/README.md), [trace](../trace/README.md) (as a peer).

<!-- readme:generated:end -->
