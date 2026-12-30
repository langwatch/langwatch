# Insight

Owns insights: short findings about a project that Langy writes for one person.
An insight has one owner, the person whose Langy made it, and only the owner
reads it or acts on it (ADR-003).

- `contract/`: schemas, the folder rules (`deriveInsightInbox`), errors, the
  `InsightApi` token and the tRPC declaration.
- `process/`: the `insight_processing` pipeline, its two Postgres projections
  and the `InsightModule`; and the `insight_daily_run` pipeline, which keeps each
  person's daily run setting on a board, wakes it, carries the run out and keeps
  how the last one ended.
- `browser/`: the Insights page, the top bar bell, the sidebar count, Copy,
  which is how an owner shares an insight, and "Daily insights" in a board's
  header, where a person sets their daily run for that board.

An insight may point at the board and widget it came from, and keeps its
evidence as a query with fixed dates. Analytics lends the links and the chart
(ADR-002).

A daily run is Langy reading one board for one person and handing back
findings, which this module checks and files for that person. Langy only reads;
filing is the module's own write (ADR-004). A person turns the run on for a board,
and it then starts once a day, around the hour they chose, in their time zone. An
operator asks for one run with the `insight-daily-run-request` task.

Behind the `release_insights` flag. Requirements: [the inbox](./specs/insight-inbox.feature)
and [the daily run](./specs/insight-daily-run.feature). Decisions: [ADRs](./adrs/README.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                        |
| Subjects       | insight                                                                                                |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser)                               |
| Api token      | `InsightApi` = `moduleApi<InsightApi>()("insight")`, `contract/src/insight.api.ts:121` (23 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                             |

## What insight owns

| Kind            | Name                                                     | Declared at                                                                                 |
| --------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Postgres table  | `InsightDailyScheduleProjection`                         | `process/src/repositories/prisma/prisma.insight-daily-schedule-projection.repository.ts:28` |
| Postgres table  | `InsightProjection`                                      | `process/src/repositories/prisma/prisma.insight-projection.repository.ts:34`                |
| Postgres table  | `InsightReaderProjection`                                | `process/src/repositories/prisma/prisma.insight-reader-projection.repository.ts:27`         |
| Postgres table  | `InsightRunInFlightProjection`                           | `process/src/repositories/prisma/prisma.insight-run-in-flight-projection.repository.ts:14`  |
| Postgres table  | `InsightProjection`                                      | `process/src/repositories/prisma/prisma.insight.repository.ts:40`                           |
| Postgres table  | `InsightReaderProjection`                                | `process/src/repositories/prisma/prisma.insight.repository.ts:40`                           |
| Stores required |                                                          | `process/src/channels/insight.channels.ts:117`                                              |
| Config          | `dailyRunTurnWaitMs` (INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS) | `contract/src/insight.config.ts:27`                                                         |

Anything else insight needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token                 | Module                                        |
| --------------- | --------------------- | --------------------------------------------- |
| `analytics`     | `AnalyticsApi`        | [analytics](../analytics/README.md)           |
| `auditLog`      | `AuditLogApi`         | [audit-log](../audit-log/README.md)           |
| `authz`         | `AuthzApi`            | [authz](../authz/README.md)                   |
| `dashboards`    | `DashboardApi`        | [dashboard](../dashboard/README.md)           |
| `featureFlags`  | `FeatureFlagApi`      | [feature-flag](../feature-flag/README.md)     |
| `langy`         | `LangyApi`            | [langy](../langy/README.md)                   |
| `notifications` | `NotificationService` | [notification](../notification/README.md)     |
| `organizations` | `OrganizationApi`     | [organization](../organization/README.md)     |
| `projects`      | `ProjectApi`          | [project](../project/README.md)               |
| `retention`     | `DataRetentionApi`    | [data-retention](../data-retention/README.md) |
| `users`         | `UserApi`             | [user](../user/README.md)                     |

## Who depends on insight

[ops](../ops/README.md) (as a peer).

<!-- readme:generated:end -->
