# analytics

Analytics reads: timeseries, feedback and most-used documents over trace and evaluation data, the filter options that drive them, LangWatchQL, and the evaluation analytics rows behind those reads.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| Classification | core (`modules/catalogue.json`)                                                                                |
| Subjects       | analytics                                                                                                      |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser) · [client](client)                    |
| Api token      | `AnalyticsApi` = `moduleApi<AnalyticsApi>()("analytics")`, `contract/src/analytics.api.ts:337` (42 operations) |
| Other token    | `AnalyticsLegacyApi`, `process/src/transport/analytics-legacy.rest.ts:33`                                      |
| Other token    | `AnalyticsLwqlApi`, `process/src/transport/analytics-lwql.trpc.ts:76`                                          |
| Other token    | `AnalyticsTimeseriesRestApi`, `process/src/transport/analytics.rest.ts:44`                                     |
| Other token    | `AnalyticsQueryApi`, `process/src/transport/query.rest.ts:60`                                                  |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                     |

## What analytics owns

| Kind                      | Name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Declared at                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| ClickHouse table (writes) | `evaluation_analytics`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `process/src/repositories/clickhouse/clickhouse.analytics-persistence.repository.ts:133` |
| ClickHouse table (writes) | `evaluation_analytics_rollup`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `process/src/repositories/clickhouse/clickhouse.analytics-persistence.repository.ts:352` |
| ClickHouse table (writes) | `lwql_api_key_tenant_map`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `process/src/repositories/clickhouse/clickhouse.langwatch-ql-key-map.repository.ts:42`   |
| Stores required           |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `process/src/channels/analytics.channels.ts:18`                                          |
| Stores required           | clickhouse, rateLimiter, clickhouseAdmin, databaseTarget, prisma, redis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `process/src/repositories/live/live.analytics.repositories.ts:35`                        |
| Secrets                   | `lwqlClickHousePassword` (LWQL_CLICKHOUSE_PASSWORD), `lwqlPostgresReaderPassword` (LWQL_POSTGRES_READER_PASSWORD), `queryHashKey` (API_KEY_PEPPER), `queryHashKeyFallback` (CREDENTIALS_SECRET), `queryHashKeyLastFallback` (NEXTAUTH_SECRET), `lwqlPrivateReaderPasswords` (≈ `Secret.family(LWQL_PRIVATE_READER_PASSWORD_ENV_PREFIX)`), `lwqlPrivateKeyMap` (≈ `Secret.family(LWQL_PRIVATE_KEY_MAP_ENV_PREFIX)`), `clickhouseServerKind` (≈ `storesOwner.secrets.clickhouseServerKinds`)                                                                                                                                           | `process/src/app/analytics.app.ts:726`                                                   |
| Config                    | `langwatchQl.url` (LWQL_CLICKHOUSE_URL), `langwatchQl.username` (LWQL_CLICKHOUSE_USER), `langwatchQl.database` (LWQL_DATABASE), `langwatchQl.tenantSetting` (LWQL_TENANT_SETTING), `langwatchQl.postgresHost` (LWQL_POSTGRES_HOST), `langwatchQl.accessModelMode` (LWQL_ACCESS_MODEL_MODE), `langwatchQl.sqlSingleNode` (LWQL_ACCESS_MODEL_SQL_SINGLE_NODE), `langwatchQl.clickhouseCluster` (CLICKHOUSE_CLUSTER), `langwatchQl.installMethod` (INSTALL_METHOD), `langwatchQl.aggregateMaxMembers` (LWQL_AGGREGATE_MAX_MEMBERS), `tenantAnalyticsConcurrency` (CLICKHOUSE_TENANT_ANALYTICS_CONCURRENCY), `publicBaseUrl` (BASE_HOST) | `contract/src/analytics.config.ts:17`                                                    |

Anything else analytics needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name           | Token              | Module                                        |
| -------------- | ------------------ | --------------------------------------------- |
| `authz`        | `AuthzApi`         | [authz](../authz/README.md)                   |
| `dataPrivacy`  | `DataPrivacyApi`   | [data-privacy](../data-privacy/README.md)     |
| `featureFlags` | `FeatureFlagApi`   | [feature-flag](../feature-flag/README.md)     |
| `plans`        | `EntitlementApi`   | [entitlement](../entitlement/README.md)       |
| `projects`     | `ProjectApi`       | [project](../project/README.md)               |
| `retention`    | `DataRetentionApi` | [data-retention](../data-retention/README.md) |
| `traces`       | `TraceApi`         | [trace](../trace/README.md)                   |

## Who depends on analytics

[automation](../automation/README.md), [dashboard](../dashboard/README.md), [digest](../../enterprise/modules/digest/README.md), [evaluation](../evaluation/README.md), [insight](../insight/README.md), [instant-eval](../instant-eval/README.md), [monitor](../monitor/README.md), [ops](../ops/README.md) (as a peer).

<!-- readme:generated:end -->
