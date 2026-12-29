# @langwatch/analytics-process

The server half of [analytics](../README.md). Analytics reads: timeseries, feedback and most-used documents over trace and evaluation data, the filter options that drive them, LangWatchQL, and the evaluation analytics rows behind those reads.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("analytics").withRepositories(analyticsRepositories).withChannels(analyticsChannels).withApi(AnalyticsModule).withTransports(analyticsRest, analyticsLegacyRest, queryRest, analyticsTrpcTransport, analyticsLwqlTrpcTransport).provideMiddlewareContext(…).withEventing(lwqlReconvergenceEventing).withEventing(analyticsTraceErasureEventing).withEventing(analyticsTraceRemovalHoldsEventing).withTasks(…).withMigrations(…).withIdIndexes(ANALYTICS_ID_INDEXES, …)`, `src/analytics.module.ts:27`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`AnalyticsApi`)

The callable analytics capability shared by process peers.

Peers call these through the token, declared at `../contract/src/analytics.api.ts:85`; nothing else in this package is public.

#### `getTimeseries`

```typescript
getTimeseries(input: AnalyticsTimeseriesInput, options?: AnalyticsTimeseriesReadOptions): Promise<AnalyticsTimeseriesResult>;
```

#### `getFeedbacks`

The cost-gated reads below take the route's `cost:view` proof, as a series takes its own.

```typescript
getFeedbacks(input: AnalyticsReadInput, options: CostReadOptions): Promise<AnalyticsFeedbacksResult>;
```

#### `getFeedbacksPage`

The same feedbacks as {@link getFeedbacks}, newest first, one bounded page at a time. Refuses a cursor from another project or filter set with `validation_error`.

```typescript
getFeedbacksPage(input: AnalyticsReadInput & AnalyticsFeedbacksPageParams, options: CostReadOptions): Promise<AnalyticsFeedbacksPageResult>;
```

#### `getTopUsedDocuments`

```typescript
getTopUsedDocuments(input: AnalyticsReadInput, options: CostReadOptions): Promise<AnalyticsTopDocumentsResult>;
```

#### `filterOptions`

```typescript
filterOptions(input: { readonly projectId: string; readonly field: string; readonly startDate: number; readonly endDate: number; readonly query?: string; readonly key?: string; readonly subkey?: string; readonly filters?: Record<string, unknown>; }, options: { readonly authorization: Authorization }): Promise<AnalyticsFilterOption[]>;
```

#### `assertDashboardWidgetsEnabled`

Refuses the dashboard-widget surface unless Dashboards and LangWatchQL are both on.

```typescript
assertDashboardWidgetsEnabled(input: { projectId: string }): Promise<void>;
```

#### `upsertEvaluationAnalytics`

```typescript
upsertEvaluationAnalytics(input: AnalyticsEvaluationUpsertInput): Promise<void>;
```

#### `upsertEvaluationAnalyticsBatch`

```typescript
upsertEvaluationAnalyticsBatch(input: AnalyticsEvaluationUpsertInput[]): Promise<void>;
```

#### `findEvaluationAnalytics`

```typescript
findEvaluationAnalytics(input: AnalyticsEvaluationReadInput): Promise<{ row: AnalyticsEvaluationRow; appliedEventIds: string[]; } | null>;
```

#### `appendEvaluationAnalyticsRollup`

```typescript
appendEvaluationAnalyticsRollup(input: AnalyticsEvaluationRollupAppendInput): Promise<void>;
```

#### `appendEvaluationAnalyticsRollupBatch`

```typescript
appendEvaluationAnalyticsRollupBatch(input: AnalyticsEvaluationRollupAppendBatchInput): Promise<void>;
```

#### `findLastOccurredAt`

When the project's newest trace or evaluation since `since` occurred; empty when none did. `excludeOrigins` leaves out traces of those origins, `excludeConversationIds` Langy's own traces of those conversations; an evaluation read ignores both.

```typescript
findLastOccurredAt(input: { readonly projectId: string; readonly source: AnalyticsMetricSource; readonly since: Instant; readonly excludeOrigins?: readonly string[]; readonly excludeConversationIds?: readonly string[]; }): Promise<Instant[]>;
```

#### `isLangWatchQLAvailable`

```typescript
isLangWatchQLAvailable(): boolean;
```

#### `findAppFunctionsProvisionable`

Whether the LangWatchQL app functions can be created so every replica sees them. Empty where ClickHouse did not answer the settings the probe reads.

```typescript
findAppFunctionsProvisionable(): Promise<boolean[]>;
```

#### `langWatchQLDatabase`

The database this deployment's LangWatchQL views live in, which a module writing a statement against them has to name.

```typescript
langWatchQLDatabase(): string;
```

#### `describeLangWatchQLSchema`

Whether the eval functions are published as available is Analytics' own answer, read from this project's rollout — which is why the project is named and the caller never states the gate.

```typescript
describeLangWatchQLSchema(input: { projectId: string; protections: LangWatchQLProtections; }): Promise<LangWatchQLSchema>;
```

#### `describeQueryReference`

Both query languages in one document, pure apart from the caller's own reach, so the door answers it from memory. See ADR-154.

```typescript
describeQueryReference(input: { projectId: string; protections: LangWatchQLProtections; canRunLangWatchQL: boolean; }): Promise<QueryReference>;
```

#### `validateLangWatchQL`

Admits a statement, or throws the refusal. The verdict is what a caller storing or paging the statement needs from it, and nothing more.

```typescript
validateLangWatchQL(input: LangWatchQLValidationInput): LangWatchQLAcceptedStatement;
```

#### `validateLangWatchQLForRun`

Admits a statement for a run about to start: the placement gate, then the project's route, then the statement judged against the route's database. A saved statement uses `validateLangWatchQL`, which needs no route.

```typescript
validateLangWatchQLForRun(input: LangWatchQLValidationInput): Promise<LangWatchQLAcceptedStatement>;
```

#### `describeLangWatchQLStatement`

Judges a stored statement as the project, as its background run or as LangWatch's own, less the cost a `saver` may not see. Describes its view, WHERE and projection without ClickHouse; a refusal is `valid: false`, never a throw (ADR-235).

```typescript
describeLangWatchQLStatement(input: Readonly<{ projectId: string; sql: string; saver?: LangWatchQLStatementSaver; isBackgroundRun?: boolean; isSystemStatement?: boolean; }>): Promise<LangWatchQLStatementDescription>;
```

#### `findLangWatchQLUnseenAttributes`

The attribute keys whose absence alone empties a statement's result, and that no row of the project since `since` carries: a filter requires the key, or such keys are all it shows. Empty on any doubt: a key only excluded or a fallback, one not traced, no rows, a read past its cap.

```typescript
findLangWatchQLUnseenAttributes(input: { projectId: string; sql: string; since: Instant; }): Promise<string[]>;
```

#### `assertLangWatchQLTimeBoundOnSave`

Refuses saving a statement its run would refuse `TIME_RANGE_REQUIRED`: the flag on for every project it reads, `projects` or else `projectId`; anything else is the run's (ADR-010). Judged under `protections`, else the project's own. Throws LangWatchQLNotPermittedError.

```typescript
assertLangWatchQLTimeBoundOnSave(input: { projectId: string; projects?: readonly string[] | null | undefined; sql: string; protections?: LangWatchQLProtections; }): Promise<void>;
```

#### `describeLangWatchQLJudgements`

The judged columns a hydration plan asks for, in the catalogue's own vocabulary. Derived here because the catalogue is LangWatchQL's: which option of an eval function is its threshold, range or list is its answer.

```typescript
describeLangWatchQLJudgements(input: { appFunctions: readonly LangWatchQLAppFunctionCall[]; }): readonly LangWatchQLJudgementCall[];
```

#### `langWatchQLKeyCapFor`

The keys one execution of a hydration plan may hydrate, the lowest cap winning. Answered here because the caps are the catalogue's: a statement over conversations is bound far below one over traces.

```typescript
langWatchQLKeyCapFor(input: { appFunctions: readonly LangWatchQLAppFunctionCall[] }): number;
```

#### `mightJudgeLangWatchQL`

Whether running this statement might call a judge model, which is paid for: a text test that may say yes for one that judges nothing. For a caller that must spend nothing.

```typescript
mightJudgeLangWatchQL(input: { sql: string }): boolean;
```

#### `executeLangWatchQL`

```typescript
executeLangWatchQL(input: LangWatchQLExecuteInput): Promise<LangWatchQLQueryResult>;
```

#### `assertProjectsReadable`

Proves each project exists and holds `analytics:view` for the member, so a widget never stores a project its writer could not read.

```typescript
assertProjectsReadable(input: { userId?: string; /** The API key writing, whose reach a run would apply. It decides over `userId`. */ reach?: LangWatchQLKeyReach; projectIds: readonly string[]; /** The board's or run's project: a member's projects must lie in its organization. */ anchorProjectId: string; }): Promise<void>;
```

#### `executeLangWatchQLPass`

Re-validates the statement with the full policy, eval gate taken from the caller's answer, then runs it inside the fixed wrapper its pass names: an instant-eval read.

```typescript
executeLangWatchQLPass(input: LangWatchQLPassInput): Promise<LangWatchQLQueryResult>;
```

#### `assertLangWatchQLWithinBounds`

Counts one LangWatchQL execution against the project's per-minute limit, as every member run is counted, for a caller that runs passes on a member's behalf. Throws LangWatchQLRateLimitedError past the limit.

```typescript
assertLangWatchQLWithinBounds(input: Readonly<{ projectId: string; budget?: LangWatchQLRateBudget }>): Promise<void>;
```

#### `hydrateLangWatchQLTexts`

The extraction half of a judged plan: the same page with every judged column holding the text that would be judged rather than a verdict. No judge is called, so reading what a run judges costs nothing to judge.

```typescript
hydrateLangWatchQLTexts(input: LangWatchQLTextHydrationInput): Promise<readonly Record<string, unknown>[]>;
```

#### `hydrateLangWatchQLTextPage`

The same page, saying whether every row fit under the hydrated-bytes ceiling.

```typescript
hydrateLangWatchQLTextPage(input: LangWatchQLTextHydrationInput): Promise<LangWatchQLTextPage>;
```

#### `isWorkbenchEnabled`

Whether this project's rollout admits it to the Workbench at all.

```typescript
isWorkbenchEnabled(input: { projectId: string }): Promise<boolean>;
```

#### `isDashboardsEnabled`

Whether this project's rollout admits it to the Dashboards area at all.

```typescript
isDashboardsEnabled(input: { projectId: string }): Promise<boolean>;
```

#### `resolveProtections`

What one signed-in member may see of a project's content and spend.

```typescript
resolveProtections(input: { userId: string; projectId: string }): Promise<LangWatchQLProtections>;
```

#### `resolveApiKeyProtections`

What an API key may see of a project's content and spend — the same question {@link resolveProtections} answers for a signed-in member, asked of the credential instead of a session.

```typescript
resolveApiKeyProtections(input: { projectId: string; credential: RestCredentialPrincipal; }): Promise<LangWatchQLProtections>;
```

#### `resolveProjectProtections`

What the PROJECT itself may see, with nobody asking — the protections a job judging that project's own rows runs under, where there is neither a session nor a credential to resolve.

```typescript
resolveProjectProtections(input: Readonly<{ projectId: string }>): Promise<LangWatchQLProtections>;
```

#### `resolveSavedBackgroundQueryProtections`

The project's own view without the tools gate, only for a saved alert, automation or online evaluation running in the background, never a query a person sends, previews or saves. Temporary: remove once background runs apply the tools gate.

```typescript
resolveSavedBackgroundQueryProtections(input: Readonly<{ projectId: string }>): Promise<LangWatchQLProtections>;
```

#### `resolveSystemStatementProtections`

What a statement whose text is LangWatch's own reads as, whatever the project's rules restrict from people. Never for a statement a person can write, and never to answer one: only a worker reads the rows, and what it stores follows each reader's own access (ADR-266).

```typescript
resolveSystemStatementProtections(input: Readonly<{ projectId: string }>): Promise<LangWatchQLProtections>;
```

#### `savedWorkbenchChartPlatformUrl`

The deep link back to the Workbench editor for a saved chart in this project.

```typescript
savedWorkbenchChartPlatformUrl(input: { projectSlug: string }): string;
```

#### `resolveRunCaller`

The restricted tenant identity a member's own statement runs as, together with their protections. Refuses with `project_not_found` when the project no longer exists.

```typescript
resolveRunCaller(input: { userId: string; projectId: string }): Promise<LangWatchQLRunCaller>;
```

#### `resolveApiKeyRunCaller`

What the PROJECT itself may see, with nobody asking — what a job judging that project's own rows runs under, with neither a session nor a credential.

```typescript
resolveApiKeyRunCaller(input: Readonly<{ projectId: string }>): Promise<LangWatchQLCaller>;
```

#### `ensureLwqlKeyMapRow`

Whether the project's LangWatchQL key-map row is there, written first when missing. False when it cannot be, so a caller refuses instead of reading zero rows; never throws.

```typescript
ensureLwqlKeyMapRow(input: Readonly<{ projectId: string }>): Promise<boolean>;
```

## REST transport

### `analyticsLegacyRest`

|             |                                             |
| ----------- | ------------------------------------------- |
| Declared at | `src/transport/analytics-legacy.rest.ts:47` |
| Base URL    | none: each route's path is its address      |
| Addressing  | literal                                     |
| Credential  | project                                     |

#### `POST /api/analytics` · `postApiAnalytics`

Query analytics timeseries (legacy path)

Permission `analytics:view`. Declared at `src/transport/analytics-legacy.rest.ts:52`.

Answers at `/api/analytics`, `/api/v1/analytics`.

```typescript
// Rawbody: "text" (inline, src/transport/analytics-legacy.rest.ts:56)
```

### `analyticsRest`

|             |                                            |
| ----------- | ------------------------------------------ |
| Declared at | `src/transport/analytics.rest.ts:21`       |
| Base URL    | `/api/analytics`, twin `/api/v1/analytics` |
| Addressing  | dated                                      |
| Credential  | project                                    |
| Versions    | `2026-08-07`                               |

#### `POST /timeseries` · `postApiAnalyticsTimeseries`

Query analytics timeseries data with metrics, aggregations, and filters

Permission `analytics:view`. Declared at `src/transport/analytics.rest.ts:25`.

Answers at `/api/analytics/timeseries`, `/api/v1/analytics/timeseries`; also, undocumented, `/api/analytics/2026-08-07/timeseries`, `/api/v1/analytics/2026-08-07/timeseries`, `/api/analytics/latest/timeseries`, `/api/v1/analytics/latest/timeseries`.

```typescript
type Body = z.infer<typeof analyticsTimeseriesRestBodySchema>; // ../contract/src/analytics.input-schemas.ts:193
// Response: analyticsTimeseriesResponseSchema, ../contract/src/analytics.input-schemas.ts:203
interface Response {
  currentPeriod: Record<string, unknown>[];
  previousPeriod: Record<string, unknown>[];
}
```

### `queryRest`

|             |                                   |
| ----------- | --------------------------------- |
| Declared at | `src/transport/query.rest.ts:118` |
| Base URL    | `/api/v1/query`                   |
| Addressing  | v1-only                           |
| Credential  | api_key                           |

#### `POST /` · `postApiV1Query`

Run a LangWatchQL query

Authenticated: Any API key reaches the projects it holds analytics:view on: the fan-out and the row policy enforce the scope, and a key that reads no project is refused with `projects_unreadable` (422). Declared at `src/transport/query.rest.ts:125`.

Answers at `/api/v1/query`.

```typescript
type Body = z.infer<typeof lwqlKeyStatementSchema>; // ../contract/src/features/lwql/analytics-lwql.schemas.ts:317
type Response = z.infer<typeof lwqlResultSchema>; // ../contract/src/analytics.input-schemas.ts:215
```

#### `GET /schema` · `getApiV1QuerySchema`

Discover the queryable LangWatchQL schema

Authenticated: Any API key reaches the projects it holds analytics:view on: the fan-out and the row policy enforce the scope, and a key that reads no project is answered with an empty scope rather than a refusal. Declared at `src/transport/query.rest.ts:161`.

Answers at `/api/v1/query/schema`.

```typescript
type Response = z.infer<typeof lwqlSchemaSchema>; // ../contract/src/analytics.input-schemas.ts:217
```

#### `GET /reference` · `getApiV1QueryReference`

Discover both query languages

Authenticated: Any credential for the project may read the reference: half of what it describes is the traces family's own filter vocabulary, so a key without analytics:view is answered with the LangWatchQL half withheld rather than refused. Declared at `src/transport/query.rest.ts:185`.

Answers at `/api/v1/query/reference`.

```typescript
type Response = z.infer<typeof queryReferenceSchema>; // ../contract/src/features/lwql/query-reference.ts:228
```

## tRPC transport

### `analytics.lwql`

Contract `../contract/src/features/lwql/analytics-lwql.trpc.ts:179`, router `src/transport/analytics-lwql.trpc.ts:88`.

| Procedure                                  | Kind     | Gate                        | Input                    | Output                                |
| ------------------------------------------ | -------- | --------------------------- | ------------------------ | ------------------------------------- |
| `analytics.lwql.availability`              | query    | Permission `analytics:view` | `lwqlProjectScopeSchema` | `langWatchQLAvailabilitySchema`       |
| `analytics.lwql.schema`                    | query    | Permission `analytics:view` | `lwqlProjectScopeSchema` | `langWatchQLSchema`                   |
| `analytics.lwql.validate`                  | query    | Permission `analytics:view` | `lwqlRunRequestSchema`   | `lwqlValidationResultSchema`          |
| `analytics.lwql.spanDataFloor`             | query    | Permission `analytics:view` | `lwqlProjectScopeSchema` | `lwqlSpanDataFloorSchema`             |
| `analytics.lwql.managedPromptVersionFloor` | query    | Permission `analytics:view` | `lwqlProjectScopeSchema` | `lwqlManagedPromptVersionFloorSchema` |
| `analytics.lwql.readableProjects`          | query    | Permission `analytics:view` | `lwqlProjectScopeSchema` | `lwqlReadableProjectsSchema`          |
| `analytics.lwql.query`                     | mutation | Permission `analytics:view` | `lwqlQueryRequestSchema` | `langWatchQLQueryResultSchema`        |

```typescript
// analytics.lwql.availability
// Input: lwqlProjectScopeSchema, ../contract/src/features/lwql/analytics-lwql.trpc.ts:25
interface Input {
  projectId: string;
}
// Output: langWatchQLAvailabilitySchema, ../contract/src/features/lwql/analytics.lwql.ts:653
interface Output {
  available: boolean;
  reason?: "disabled" | "unprovisioned";
}

// analytics.lwql.schema
type Input = z.infer<typeof lwqlProjectScopeSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:25
type Output = z.infer<typeof langWatchQLSchema>; // ../contract/src/features/lwql/analytics.lwql.ts:231

// analytics.lwql.validate
// Input: lwqlRunRequestSchema, ../contract/src/features/lwql/analytics-lwql.trpc.ts:33
interface Input {
  projectId: string;
  sql: string;
  parameters?: Record<string, string | number | boolean | null>;
  timeWindow?: {
    start: string | number | unknown;
    end: string | number | unknown;
  };
  granularitySeconds?: 1 | 60 | 3600 | 86400 | 604800;
  timeZone?: string;
}
type Output = z.infer<typeof lwqlValidationResultSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:126

// analytics.lwql.spanDataFloor
type Input = z.infer<typeof lwqlProjectScopeSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:25
// Output: lwqlSpanDataFloorSchema, ../contract/src/features/lwql/analytics-lwql.trpc.ts:157
interface Output {
  from: string | null;
  rebuilding: boolean;
}

// analytics.lwql.managedPromptVersionFloor
type Input = z.infer<typeof lwqlProjectScopeSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:25
// Output: lwqlManagedPromptVersionFloorSchema, ../contract/src/features/lwql/analytics-lwql.trpc.ts:174
interface Output {
  from: string | null;
  rebuilding: boolean;
  unknown: boolean;
}

// analytics.lwql.readableProjects
type Input = z.infer<typeof lwqlProjectScopeSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:25
// Output: lwqlReadableProjectsSchema, ../contract/src/features/lwql/analytics-lwql.trpc.ts:146
interface Output {
  projects: {
    id: string;
    name: string;
  }[];
}

// analytics.lwql.query
type Input = z.infer<typeof lwqlQueryRequestSchema>; // ../contract/src/features/lwql/analytics-lwql.trpc.ts:73
type Output = z.infer<typeof langWatchQLQueryResultSchema>; // ../contract/src/features/lwql/analytics.lwql.ts:130
```

### `analytics`

Contract `../contract/src/analytics.trpc.ts:56`, router `src/transport/analytics.trpc.ts:11`.

| Procedure                    | Kind  | Gate                        | Input                               | Output                               |
| ---------------------------- | ----- | --------------------------- | ----------------------------------- | ------------------------------------ |
| `analytics.getTimeseries`    | query | Permission `analytics:view` | `timeseriesInputSchema`             | `analyticsTimeseriesResultSchema`    |
| `analytics.dataForFilter`    | query | Permission `analytics:view` | `analyticsDataForFilterInputSchema` | `analyticsFilterOptionsResultSchema` |
| `analytics.topUsedDocuments` | query | Permission `cost:view`      | `sharedFiltersInputSchema`          | `analyticsTopDocumentsResultSchema`  |
| `analytics.feedbacks`        | query | Permission `cost:view`      | `sharedFiltersInputSchema`          | `analyticsFeedbacksResultSchema`     |
| `analytics.feedbacksPage`    | query | Permission `cost:view`      | `analyticsFeedbacksPageInputSchema` | `analyticsFeedbacksPageResultSchema` |

```typescript
// analytics.getTimeseries
type Input = z.infer<typeof timeseriesInputSchema>; // ../contract/src/analytics.input-schemas.ts:144
// Output: analyticsTimeseriesResultSchema, ../contract/src/analytics.timeseries.ts:112
interface Output {
  previousPeriod: {
    date: string;
    [key: string]: number | string | Record<string, Record<string, number>>;
  }[];
  currentPeriod: {
    date: string;
    [key: string]: number | string | Record<string, Record<string, number>>;
  }[];
}

// analytics.dataForFilter
type Input = z.infer<typeof analyticsDataForFilterInputSchema>; // ../contract/src/analytics.trpc.ts:44
// Output: analyticsFilterOptionsResultSchema, ../contract/src/analytics.timeseries.ts:283
interface Output {
  options: {
    field: string;
    label: string;
    count: number;
  }[];
}

// analytics.topUsedDocuments
type Input = z.infer<typeof sharedFiltersInputSchema>; // ../contract/src/analytics.input-schemas.ts:85
// Output: analyticsTopDocumentsResultSchema, ../contract/src/analytics.timeseries.ts:259
interface Output {
  topDocuments: {
    documentId: string;
    count: number;
    traceId: string;
    content?: string;
  }[];
  totalUniqueDocuments: number;
}

// analytics.feedbacks
type Input = z.infer<typeof sharedFiltersInputSchema>; // ../contract/src/analytics.input-schemas.ts:85
type Output = z.infer<typeof analyticsFeedbacksResultSchema>; // ../contract/src/analytics.timeseries.ts:173

// analytics.feedbacksPage
type Input = z.infer<typeof analyticsFeedbacksPageInputSchema>; // ../contract/src/analytics.trpc.ts:54
type Output = z.infer<typeof analyticsFeedbacksPageResultSchema>; // ../contract/src/analytics.timeseries.ts:235
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `lwql_reconvergence` (aggregate `global`)

Declared at `src/eventing/analytics-lwql-reconvergence.pipeline.ts:85`.

| Kind            | Name                              | Handles                                                                                    | Declared at                                                 |
| --------------- | --------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| process manager | `lwql_key_map_push`               | every 5 min (`LWQL_KEY_MAP_PUSH_INTERVAL_MS = 5 * 60_000`); intents `push` (outbox)        | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:110` |
| process manager | `lwqlReconvergence`               | every 5 min (`LWQL_RECONVERGENCE_INTERVAL_MS = 5 * 60_000`); intents `reconverge` (outbox) | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:121` |
| peer subscriber | `syncLwqlKeyMapRow`               | `lw.project.created` from [project](../../project/README.md)                               | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:90`  |
| peer subscriber | `pushLwqlKeyMapOnProjectCreated`  | `lw.project.created` from [project](../../project/README.md)                               | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:95`  |
| peer subscriber | `pushLwqlKeyMapOnProjectArchived` | `lw.project.archived` from [project](../../project/README.md)                              | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:100` |
| peer subscriber | `pushLwqlKeyMapOnProjectRevived`  | `lw.project.revived` from [project](../../project/README.md)                               | `src/eventing/analytics-lwql-reconvergence.pipeline.ts:105` |

### Pipeline `analytics_trace_erasure` (aggregate `analytics_trace_erasure`)

Declared at `src/eventing/analytics-trace-erasure.pipeline.ts:168`. Events: `analyticsTraceRowsErasedEventSchema`, `analyticsTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                            |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/analytics-trace-erasure.pipeline.ts:173` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/analytics-trace-erasure.pipeline.ts:174` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/analytics-trace-erasure.pipeline.ts:175` |

### Pipeline `analytics_trace_removal_holds` (aggregate `global`)

Declared at `src/eventing/analytics-trace-removal-holds.pipeline.ts:36`.

| Kind            | Name                                | Handles                                                              | Declared at                                                 |
| --------------- | ----------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| peer subscriber | `analyticsHoldArchivedTraceAnswers` | `lw.trace.archived` from [trace](../../trace/README.md)              | `src/eventing/analytics-trace-removal-holds.pipeline.ts:43` |
| peer subscriber | `analyticsHoldRestoredTraceAnswers` | `lw.trace.restored` from [trace](../../trace/README.md)              | `src/eventing/analytics-trace-removal-holds.pipeline.ts:48` |
| peer subscriber | `analyticsHoldErasedTraceAnswers`   | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/analytics-trace-removal-holds.pipeline.ts:53` |

### Tasks

Run by the tasks process, before serve.

| Task                          | Class                         | Declared at                                        |
| ----------------------------- | ----------------------------- | -------------------------------------------------- |
| `lwql-key-map-conflict-clear` | `LwqlKeyMapConflictClearTask` | `src/tasks/lwql-key-map-conflict-clear.task.ts:13` |

## Configuration

| Kind   | Leaf                              | Environment variable                                       | Declared at                              |
| ------ | --------------------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| secret | `lwqlClickHousePassword`          | `LWQL_CLICKHOUSE_PASSWORD`                                 | `src/app/analytics.app.ts:723`           |
| secret | `lwqlPostgresReaderPassword`      | `LWQL_POSTGRES_READER_PASSWORD`                            | `src/app/analytics.app.ts:724`           |
| secret | `queryHashKey`                    | `API_KEY_PEPPER`                                           | `src/app/analytics.app.ts:725`           |
| secret | `queryHashKeyFallback`            | `CREDENTIALS_SECRET`                                       | `src/app/analytics.app.ts:726`           |
| secret | `queryHashKeyLastFallback`        | `NEXTAUTH_SECRET`                                          | `src/app/analytics.app.ts:727`           |
| secret | `lwqlPrivateReaderPasswords`      | ≈ `Secret.family(LWQL_PRIVATE_READER_PASSWORD_ENV_PREFIX)` | `src/app/analytics.app.ts:729`           |
| secret | `lwqlPrivateKeyMap`               | ≈ `Secret.family(LWQL_PRIVATE_KEY_MAP_ENV_PREFIX)`         | `src/app/analytics.app.ts:731`           |
| secret | `clickhouseServerKind`            | ≈ `storesOwner.secrets.clickhouseServerKinds`              | `src/app/analytics.app.ts:733`           |
| config | `langwatchQl.url`                 | `LWQL_CLICKHOUSE_URL`                                      | `../contract/src/analytics.config.ts:17` |
| config | `langwatchQl.username`            | `LWQL_CLICKHOUSE_USER`                                     | `../contract/src/analytics.config.ts:18` |
| config | `langwatchQl.database`            | `LWQL_DATABASE`                                            | `../contract/src/analytics.config.ts:19` |
| config | `langwatchQl.tenantSetting`       | `LWQL_TENANT_SETTING`                                      | `../contract/src/analytics.config.ts:20` |
| config | `langwatchQl.postgresHost`        | `LWQL_POSTGRES_HOST`                                       | `../contract/src/analytics.config.ts:21` |
| config | `langwatchQl.accessModelMode`     | `LWQL_ACCESS_MODEL_MODE`                                   | `../contract/src/analytics.config.ts:22` |
| config | `langwatchQl.sqlSingleNode`       | `LWQL_ACCESS_MODEL_SQL_SINGLE_NODE`                        | `../contract/src/analytics.config.ts:23` |
| config | `langwatchQl.clickhouseCluster`   | `CLICKHOUSE_CLUSTER`                                       | `../contract/src/analytics.config.ts:25` |
| config | `langwatchQl.installMethod`       | `INSTALL_METHOD`                                           | `../contract/src/analytics.config.ts:27` |
| config | `langwatchQl.aggregateMaxMembers` | `LWQL_AGGREGATE_MAX_MEMBERS`                               | `../contract/src/analytics.config.ts:29` |
| config | `tenantAnalyticsConcurrency`      | `CLICKHOUSE_TENANT_ANALYTICS_CONCURRENCY`                  | `../contract/src/analytics.config.ts:35` |
| config | `publicBaseUrl`                   | `BASE_HOST`                                                | `../contract/src/analytics.config.ts:40` |

<!-- readme:generated:end -->
