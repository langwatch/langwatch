# instant-eval

Instant evaluations: the opt-in, the estimate, and running or cancelling an instant evaluation over sampled data.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                                          |
| Subjects       | instant-eval                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md) · [client](client)                                                   |
| Api token      | `InstantEvalApi` = `moduleApi<InstantEvalApi>()("instant-eval")`, `contract/src/instant-eval.api.ts:346` (23 operations) |
| Other token    | `InstantEvalBrowserApi`, `process/src/transport/instant-eval.trpc.ts:48`                                                 |
| Installed by   | api, worker, tasks (process)                                                                                             |

## What instant-eval owns

| Kind                      | Name                                                                                                                                                                               | Declared at                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| ClickHouse table (writes) | `eval_results_by_question`                                                                                                                                                         | `process/src/repositories/clickhouse/clickhouse.eval-results-fill.repository.ts:86`       |
| ClickHouse table (writes) | `eval_results`                                                                                                                                                                     | `process/src/repositories/clickhouse/clickhouse.eval-results.repository.ts:194`           |
| ClickHouse table (writes) | `instant_eval_judgments`                                                                                                                                                           | `process/src/repositories/clickhouse/clickhouse.instant-eval-judgments.repository.ts:143` |
| ClickHouse table (writes) | `instant_eval_runs`                                                                                                                                                                | `process/src/repositories/clickhouse/clickhouse.instant-eval-run.repository.ts:258`       |
| Stores required           |                                                                                                                                                                                    | `process/src/channels/instant-eval.channels.ts:22`                                        |
| Stores required           | clickhouse, redis                                                                                                                                                                  | `process/src/repositories/live/live.instant-eval.repositories.ts:16`                      |
| Config                    | `classifier` (INSTANT_EVAL_CLASSIFIER), `isBounded` (INSTANT_EVAL_BOUNDED), `queryTokenBudget` (INSTANT_EVAL_QUERY_TOKEN_BUDGET), `isSaas` (IS_SAAS), `nodeEnvironment` (NODE_ENV) | `contract/src/instant-eval.config.ts:10`                                                  |

Anything else instant-eval needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name             | Token              | Module                                                |
| ---------------- | ------------------ | ----------------------------------------------------- |
| `analytics`      | `AnalyticsApi`     | [analytics](../analytics/README.md)                   |
| `authz`          | `AuthzApi`         | [authz](../authz/README.md)                           |
| `billing`        | `BillingApi`       | [billing](../../enterprise/modules/billing/README.md) |
| `featureFlags`   | `FeatureFlagApi`   | [feature-flag](../feature-flag/README.md)             |
| `gateway`        | `GatewayApi`       | [gateway](../gateway/README.md)                       |
| `modelProviders` | `ModelProviderApi` | [model-provider](../model-provider/README.md)         |
| `organizations`  | `OrganizationApi`  | [organization](../organization/README.md)             |
| `plans`          | `EntitlementApi`   | [entitlement](../entitlement/README.md)               |
| `retention`      | `DataRetentionApi` | [data-retention](../data-retention/README.md)         |
| `traces`         | `TraceApi`         | [trace](../trace/README.md)                           |

## Who depends on instant-eval

[connect](../../enterprise/modules/connect/README.md), [ops](../ops/README.md), [staff-access](../staff-access/README.md) (as a peer).

<!-- readme:generated:end -->
