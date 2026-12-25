# evaluation

Evaluations: running evaluators against traces, the evaluation runs that record their results, and the evaluator lists peers read.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                                    |
| Subjects       | evaluation                                                                                                         |
| Halves         | [contract](contract) · [process](process/README.md)                                                                |
| Api token      | `EvaluationApi` = `moduleApi<EvaluationApi>()("evaluation")`, `contract/src/evaluation.api.ts:268` (48 operations) |
| Installed by   | api, worker, tasks (process)                                                                                       |

## What evaluation owns

| Kind                      | Name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Declared at                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Postgres table            | `OnlineEvaluationBackfill`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `process/src/repositories/prisma/prisma.evaluation-backfill.repository.ts:66`              |
| Postgres table            | `OnlineEvaluationBatchWindow`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `process/src/repositories/prisma/prisma.evaluation-batch-window.repository.ts:67`          |
| Postgres table            | `Cost`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `process/src/repositories/prisma/prisma.evaluation-cost.repository.ts:24`                  |
| ClickHouse table (writes) | `evaluation_runs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `process/src/repositories/clickhouse/clickhouse.evaluation-stored-error.repository.ts:291` |
| Stores required           |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `process/src/channels/http/http.evaluation.channels.ts:17`                                 |
| Stores required           | prisma, clickhouse, redis, objectStorage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `process/src/repositories/live/live.evaluation.repositories.ts:30`                         |
| Secrets                   | `openAi` (OPENAI_API_KEY), `azureContentSafety` (AZURE_CONTENT_SAFETY_KEY)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `process/src/app/evaluation.app.ts:410`                                                    |
| Config                    | `isSaas` (IS_SAAS), `langevalsEndpoint` (LANGEVALS_ENDPOINT), `stagingThresholdBytes` (LANGEVALS_STAGING_THRESHOLD_BYTES), `stagingTtlSeconds` (LANGEVALS_STAGING_TTL_SECONDS), `evaluationMaxPayloadBytes` (EVAL_MAX_PAYLOAD_BYTES), `topicClusteringMaxPayloadBytes` (TOPIC_CLUSTERING_MAX_PAYLOAD_BYTES), `inputsInlineMaxBytes` (LANGWATCH_EVAL_INPUTS_INLINE_MAX_BYTES), `inputsHardCeilingBytes` (LANGWATCH_EVAL_INPUTS_HARD_CEILING_BYTES), `azureContentSafetyEndpoint` (AZURE_CONTENT_SAFETY_ENDPOINT), `enablePresidio` (LANGWATCH_ENABLE_PRESIDIO), `evaluatorRetryWindowMinutes` (LANGWATCH_EVALUATOR_RETRY_WINDOW_MINUTES), `foldCacheTtlSeconds` (LANGWATCH_FOLD_CACHE_TTL_SECONDS) | `contract/src/evaluation.config.ts:44`                                                     |

Anything else evaluation needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name             | Token                 | Module                                                |
| ---------------- | --------------------- | ----------------------------------------------------- |
| `analytics`      | `AnalyticsApi`        | [analytics](../analytics/README.md)                   |
| `authz`          | `AuthzApi`            | [authz](../authz/README.md)                           |
| `datasets`       | `DatasetApi`          | [dataset](../dataset/README.md)                       |
| `evaluators`     | `EvaluatorApi`        | [evaluator](../evaluator/README.md)                   |
| `featureFlags`   | `FeatureFlagApi`      | [feature-flag](../feature-flag/README.md)             |
| `judges`         | `InstantEvalJudgeApi` | [instant-eval-judge](../instant-eval-judge/README.md) |
| `modelProviders` | `ModelProviderApi`    | [model-provider](../model-provider/README.md)         |
| `monitors`       | `MonitorApi`          | [monitor](../monitor/README.md)                       |
| `notifications`  | `NotificationService` | [notification](../notification/README.md)             |
| `organizations`  | `OrganizationApi`     | [organization](../organization/README.md)             |
| `plans`          | `EntitlementApi`      | [entitlement](../entitlement/README.md)               |
| `privacy`        | `DataPrivacyApi`      | [data-privacy](../data-privacy/README.md)             |
| `projects`       | `ProjectApi`          | [project](../project/README.md)                       |
| `retention`      | `DataRetentionApi`    | [data-retention](../data-retention/README.md)         |
| `storedObjects`  | `StoredObjectApi`     | [stored-object](../stored-object/README.md)           |
| `traces`         | `TraceApi`            | [trace](../trace/README.md)                           |
| `workflows`      | `WorkflowApi`         | [workflow](../workflow/README.md)                     |

## Who depends on evaluation

[automation](../automation/README.md), [experiment](../experiment/README.md), [gateway](../gateway/README.md), [scenario](../scenario/README.md), [staff-access](../staff-access/README.md), [topic](../topic/README.md) (as a peer).

<!-- readme:generated:end -->
