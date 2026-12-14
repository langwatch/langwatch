# coding-agent

Coding-agent observability: sessions built from coding-agent traces, their transcripts, and the pull requests those sessions are linked to.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                                          |
| Subjects       | coding-agent                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser) · [client](client)                              |
| Api token      | `CodingAgentApi` = `moduleApi<CodingAgentApi>()("coding-agent")`, `contract/src/coding-agent.api.ts:175` (22 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                               |

## What coding-agent owns

| Kind                      | Name                                                                            | Declared at                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ClickHouse table (writes) | `coding_agent_session_declarations`                                             | `process/src/repositories/clickhouse/clickhouse.coding-agent-session-declarations.repository.ts:80` |
| ClickHouse table (writes) | `coding_agent_session_events`                                                   | `process/src/repositories/clickhouse/clickhouse.coding-agent-session-event.repository.ts:221`       |
| ClickHouse table (writes) | `coding_agent_sessions`                                                         | `process/src/repositories/clickhouse/clickhouse.coding-agent-session.repository.ts:644`             |
| ClickHouse table (writes) | `coding_agent_trace_sessions`                                                   | `process/src/repositories/clickhouse/clickhouse.coding-agent-trace-session.repository.ts:134`       |
| ClickHouse table (writes) | `session_metric_series`                                                         | `process/src/repositories/clickhouse/clickhouse.session-metric-series.repository.ts:93`             |
| Stores required           | clickhouse                                                                      | `process/src/repositories/clickhouse/clickhouse.coding-agent.repositories.ts:26`                    |
| Stores required           | clickhouse, redis                                                               | `process/src/repositories/live/live.coding-agent.repositories.ts:13`                                |
| Secrets                   | `repositoryKey` (CREDENTIALS_SECRET), `repositoryKeyFallback` (NEXTAUTH_SECRET) | `process/src/app/coding-agent.app.ts:163`                                                           |
| Config                    | `foldCacheTtlSeconds` (LANGWATCH_FOLD_CACHE_TTL_SECONDS)                        | `contract/src/coding-agent.config.ts:4`                                                             |

Anything else coding-agent needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token               | Module                                                      |
| --------------- | ------------------- | ----------------------------------------------------------- |
| `auditLog`      | `AuditLogApi`       | [audit-log](../audit-log/README.md)                         |
| `authz`         | `AuthzApi`          | [authz](../authz/README.md)                                 |
| `github`        | `GithubApi`         | [github](../github/README.md)                               |
| `governance`    | `GovernanceRestApi` | [governance](../../enterprise/modules/governance/README.md) |
| `metrics`       | `MetricApi`         | [metric](../metric/README.md)                               |
| `organizations` | `OrganizationApi`   | [organization](../organization/README.md)                   |
| `projects`      | `ProjectApi`        | [project](../project/README.md)                             |
| `retention`     | `DataRetentionApi`  | [data-retention](../data-retention/README.md)               |
| `traces`        | `TraceApi`          | [trace](../trace/README.md)                                 |
| `users`         | `UserApi`           | [user](../user/README.md)                                   |

## Who depends on coding-agent

[ops](../ops/README.md), [staff-access](../staff-access/README.md) (as a peer).

<!-- readme:generated:end -->
