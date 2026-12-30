# @langwatch/insight-process

The server half of [insight](../README.md). The `insight_processing` pipeline, its two Postgres projections and the doors of the inbox; and the `insight_daily_run` pipeline, whose process wakes each person's daily run on a board, carries it out and keeps how it ended.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("insight").withRepositories(insightRepositories).withChannels(insightChannels).withApi(InsightModule).withTransports(insightTrpcTransport, insightRest).provideMiddlewareContext(…).withEventing(insightEventing).withEventing(insightDailyRunEventing).withTasks(…)`, `src/insight.module.ts:19`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`InsightApi`)

Each person's own insights in a project, and its team insights. Every operation refuses with `insights_not_enabled` while `release_insights` is off; another person's insight answers `insight_not_found`, as an unknown id does. Team reads name no reader (ADR-006, 14 and 15).

Peers call these through the token, declared at `../contract/src/insight.api.ts:38`; nothing else in this package is public.

#### `findInsights`

The reader's own insights in the project, newest first, each with their own state.

```typescript
findInsights(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
```

#### `findTeamInsights`

The project's newest team insights, each with the reader's own state (ADR-006, 1 and 4).

```typescript
findTeamInsights(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
```

#### `fileInsight`

Files an insight the reader owns; the answer is the entry as their inbox will show it.

```typescript
fileInsight(input: FileInsightInput & Reader): Promise<InsightEntry>;
```

#### `fileTeamInsight`

Files a team insight from a team Langy turn, the project's and nobody's. Its turn source is read from the turn, never from the input; one already filed with that source is renewed. Any bad action refuses it whole with `validation_error`, naming each in `meta.fieldErrors`.

```typescript
fileTeamInsight(input: FileTeamInsightInput): Promise<InsightRecord>;
```

#### `markInsightsSeen`

Ids of another person's insights are skipped, like ids no insight has.

```typescript
markInsightsSeen(input: { projectId: string; insightIds: readonly string[] } & Reader): Promise<void>;
```

#### `archiveInsight`

"Mark done": moves the insight to the reader's Archived folder.

```typescript
archiveInsight(input: { projectId: string; insightId: string } & Reader): Promise<void>;
```

#### `keepInsight`

"Still relevant": back in the reader's inbox, whatever its validity says.

```typescript
keepInsight(input: { projectId: string; insightId: string } & Reader): Promise<void>;
```

#### `runInsightAction`

A click on a card's action: the stored prompt is posted to Langy as the clicker, once per click id; an empty prompt only marks the insight done. This, comment, postpone and both agent reads also refuse with `insight_actions_not_enabled` while `release_insight_actions` is off.

```typescript
runInsightAction(input: RunInsightActionInput & Reader & { clicker: InsightClicker }): Promise<InsightActionRun>;
```

#### `commentOnInsight`

Posts the reader's comment on the insight to Langy as them, once per click id.

```typescript
commentOnInsight(input: CommentOnInsightInput & Reader & { clicker: InsightClicker }): Promise<InsightCommentSent>;
```

#### `postponeInsight`

Out of the reader's Inbox and unread count for the chosen days; "Still relevant" undoes it.

```typescript
postponeInsight(input: PostponeInsightInput & Reader): Promise<void>;
```

#### `getReactions`

Each member's opened, reacted and acted on the project's team insights the filters match, one entry each. A personal insight, or another project's, is left out like an unknown id.

```typescript
getReactions(input: GetInsightReactionsInput): Promise<InsightReactions[]>;
```

#### `getInsightReactions`

One team insight's reactions; a personal or another project's answers `insight_not_found`.

```typescript
getInsightReactions(input: { projectId: string; insightId: string }): Promise<InsightReactions>;
```

#### `findBySource`

The project's insights filed from this turn source, kind and ref matched exactly.

```typescript
findBySource(input: FindInsightsBySourceInput): Promise<InsightRecord[]>;
```

#### `listInsightsForAgent`

The reader's own insights, for an outside agent reading them by REST or MCP.

```typescript
listInsightsForAgent(input: { projectId: string } & Reader): Promise<InsightEntry[]>;
```

#### `getInsightForAgent`

One of the reader's own insights or a team insight, by id, for an outside agent.

```typescript
getInsightForAgent(input: { projectId: string; insightId: string } & Reader): Promise<InsightEntry>;
```

#### `requestDailyRun`

Asks for one daily insights run now, for a person on a board. The answer names the request, never a run: the worker starts none for it while a run is in flight for that board.

```typescript
requestDailyRun(input: RequestInsightDailyRunInput): Promise<{ requestId: string }>;
```

#### `runDailyRunNow`

The reader's own Run now: the same request, refused with `validation_error` unless their daily run on the board is on.

```typescript
runDailyRunNow(input: RequestInsightDailyRunInput): Promise<InsightDailyRunRequested>;
```

#### `findDailyRuns`

The reader's own runs in the project, one per board, each with how its last run ended.

```typescript
findDailyRuns(input: { projectId: string } & Reader): Promise<InsightDailyRun[]>;
```

#### `findDailyRunSettings`

The reader's own daily run on every board they have one on in the project, each with its setting as {@link getDailyRunSetting} reads it: the inbox names a run that did not end well.

```typescript
findDailyRunSettings(input: { projectId: string } & Reader): Promise<InsightBoardDailyRun[]>;
```

#### `getDailyRunSetting`

The reader's own daily run on one board: `undecided` until they turned it on or off.

```typescript
getDailyRunSetting(input: InsightBoardDailyRunScope & Reader): Promise<InsightDailyRunSetting>;
```

#### `configureDailyRun`

Turns the reader's daily run on for a board, or changes its hour, zone or maximum. A stored board the reader cannot open answers `dashboard_not_found`, like one that does not exist.

```typescript
configureDailyRun(input: ConfigureInsightDailyRunInput & Reader): Promise<void>;
```

#### `turnOffDailyRun`

Turns the reader's daily run off for a board.

```typescript
turnOffDailyRun(input: TurnOffInsightDailyRunInput & Reader): Promise<void>;
```

#### `findOperatorDailySchedules`

Every person's daily run that is on or off, in every project, for the operator's list: the ones that are on first. It names no reader and asks no flag; its door asks the operator.

```typescript
findOperatorDailySchedules(input: { limit: number }): Promise<InsightOperatorDailySchedule[]>;
```

## REST transport

### `insightRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/insight.rest.ts:30`       |
| Base URL    | `/api/insights`, twin `/api/v1/insights` |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |

#### `GET /` · `getApiInsights`

List the key owner's own insights in the project, newest first

Permission `analytics:view`. Declared at `src/transport/insight.rest.ts:34`.

Answers at `/api/insights`, `/api/v1/insights`; also, undocumented, `/api/insights/2026-08-07`, `/api/v1/insights/2026-08-07`, `/api/insights/latest`, `/api/v1/insights/latest`.

```typescript
// Response: insightEntrySchema.array() (inline, src/transport/insight.rest.ts:38)
```

#### `GET /:insightId` · `getApiInsightsById`

Get one of the key owner's insights, or one of the project's team insights, by its ID

Permission `analytics:view`. Declared at `src/transport/insight.rest.ts:49`.

Answers at `/api/insights/:insightId`, `/api/v1/insights/:insightId`; also, undocumented, `/api/insights/2026-08-07/:insightId`, `/api/v1/insights/2026-08-07/:insightId`, `/api/insights/latest/:insightId`, `/api/v1/insights/latest/:insightId`.

```typescript
// Params: insightRestParamsSchema, ../contract/src/insight.ts:471
interface Params {
  insightId: string;
}
type Response = z.infer<typeof insightEntrySchema>; // ../contract/src/insight.ts:346
```

#### `GET /:insightId/reactions` · `getApiInsightsByIdReactions`

Get each member's reactions to one of the project's team insights

Permission `analytics:view`. Declared at `src/transport/insight.rest.ts:76`.

Answers at `/api/insights/:insightId/reactions`, `/api/v1/insights/:insightId/reactions`; also, undocumented, `/api/insights/2026-08-07/:insightId/reactions`, `/api/v1/insights/2026-08-07/:insightId/reactions`, `/api/insights/latest/:insightId/reactions`, `/api/v1/insights/latest/:insightId/reactions`.

```typescript
type Params = z.infer<typeof insightRestParamsSchema>; // ../contract/src/insight.ts:471
type Response = z.infer<typeof insightReactionsSchema>; // ../contract/src/insight.ts:402
```

## tRPC transport

### `insights`

Contract `../contract/src/insight.trpc.ts:39`, router `src/transport/insight.trpc.ts:29`.

| Procedure                         | Kind     | Gate                                         | Input                                 | Output                           |
| --------------------------------- | -------- | -------------------------------------------- | ------------------------------------- | -------------------------------- |
| `insights.getAll`                 | query    | Permission `analytics:view`                  | `insightProjectScopeSchema`           | inline                           |
| `insights.getTeam`                | query    | Permission `analytics:view`                  | `insightProjectScopeSchema`           | inline                           |
| `insights.file`                   | mutation | Permission `analytics:view`                  | `fileInsightInputSchema`              | `insightEntrySchema`             |
| `insights.markSeen`               | mutation | Permission `analytics:view`                  | `markInsightsSeenInputSchema`         | inline                           |
| `insights.archive`                | mutation | Permission `analytics:view`                  | `insightScopeSchema`                  | inline                           |
| `insights.keep`                   | mutation | Permission `analytics:view`                  | `insightScopeSchema`                  | inline                           |
| `insights.runAction`              | mutation | Permission `analytics:view and langy:create` | `runInsightActionInputSchema`         | `insightActionRunSchema`         |
| `insights.comment`                | mutation | Permission `analytics:view and langy:create` | `commentOnInsightInputSchema`         | `insightCommentSentSchema`       |
| `insights.postpone`               | mutation | Permission `analytics:view`                  | `postponeInsightInputSchema`          | inline                           |
| `insights.getReactions`           | query    | Permission `analytics:view`                  | `getInsightReactionsInputSchema`      | inline                           |
| `insights.getBoardDailyRun`       | query    | Permission `analytics:view`                  | `insightBoardDailyRunScopeSchema`     | `insightDailyRunSettingSchema`   |
| `insights.getDailyRuns`           | query    | Permission `analytics:view`                  | `insightProjectScopeSchema`           | inline                           |
| `insights.configureBoardDailyRun` | mutation | Permission `analytics:view and langy:create` | `configureInsightDailyRunInputSchema` | inline                           |
| `insights.turnOffBoardDailyRun`   | mutation | Permission `analytics:view`                  | `turnOffInsightDailyRunInputSchema`   | inline                           |
| `insights.runBoardDailyRunNow`    | mutation | Permission `analytics:view and langy:create` | `runInsightDailyRunNowInputSchema`    | `insightDailyRunRequestedSchema` |

```typescript
// insights.getAll
// Input: insightProjectScopeSchema, ../contract/src/insight.ts:365
interface Input {
  projectId: string;
}
// Output: insightEntrySchema.array() (inline, ../contract/src/insight.trpc.ts:42)

// insights.getTeam
type Input = z.infer<typeof insightProjectScopeSchema>; // ../contract/src/insight.ts:365
// Output: insightEntrySchema.array() (inline, ../contract/src/insight.trpc.ts:47)

// insights.file
type Input = z.infer<typeof fileInsightInputSchema>; // ../contract/src/insight.ts:448
type Output = z.infer<typeof insightEntrySchema>; // ../contract/src/insight.ts:346

// insights.markSeen
// Input: markInsightsSeenInputSchema, ../contract/src/insight.ts:484
interface Input {
  projectId: string;
  insightIds: string[];
}
// Output: inline, ../contract/src/insight.trpc.ts:55
type Output = unknown;

// insights.archive
// Input: insightScopeSchema, ../contract/src/insight.ts:465
interface Input {
  projectId: string;
  insightId: string;
}
// Output: inline, ../contract/src/insight.trpc.ts:59
type Output = unknown;

// insights.keep
type Input = z.infer<typeof insightScopeSchema>; // ../contract/src/insight.ts:465
// Output: inline, ../contract/src/insight.trpc.ts:63
type Output = unknown;

// insights.runAction
// Input: runInsightActionInputSchema, ../contract/src/insight.ts:506
interface Input {
  projectId: string;
  insightId: string;
  actionId: string;
  clickId: string;
  editedDraft?: string;
}
// Output: insightActionRunSchema, ../contract/src/insight.ts:524
type Output =
  | {
      outcome: "sent";
      status: "started" | "queued";
      turnId: string;
      conversationId: string;
    }
  | {
      outcome: "dismissed";
    };

// insights.comment
// Input: commentOnInsightInputSchema, ../contract/src/insight.ts:539
interface Input {
  projectId: string;
  insightId: string;
  clickId: string;
  text: string;
}
// Output: insightCommentSentSchema, ../contract/src/insight.ts:547
interface Output {
  status: "started" | "queued";
  turnId: string;
  conversationId: string;
}

// insights.postpone
// Input: postponeInsightInputSchema, ../contract/src/insight.ts:558
interface Input {
  projectId: string;
  insightId: string;
  days: 1 | 3 | 7;
}
// Output: inline, ../contract/src/insight.trpc.ts:76
type Output = unknown;

// insights.getReactions
// Input: getInsightReactionsInputSchema, ../contract/src/insight.ts:415
interface Input {
  projectId: string;
  insightIds?: string[];
  source?: {
    kind: "evaluation_investigation";
    ref: {
      monitorId: string;
      idempotencyKey: string;
    };
  };
}
// Output: insightReactionsSchema.array() (inline, ../contract/src/insight.trpc.ts:81)

// insights.getBoardDailyRun
// Input: insightBoardDailyRunScopeSchema, ../contract/src/insight-daily-run.ts:327
interface Input {
  projectId: string;
  board: {
    kind: "dashboard" | "template";
    id: string;
  };
}
type Output = z.infer<typeof insightDailyRunSettingSchema>; // ../contract/src/insight-daily-run.ts:277

// insights.getDailyRuns
type Input = z.infer<typeof insightProjectScopeSchema>; // ../contract/src/insight.ts:365
// Output: insightBoardDailyRunSchema.array() (inline, ../contract/src/insight.trpc.ts:91)

// insights.configureBoardDailyRun
type Input = z.infer<typeof configureInsightDailyRunInputSchema>; // ../contract/src/insight-daily-run.ts:340
// Output: inline, ../contract/src/insight.trpc.ts:95
type Output = unknown;

// insights.turnOffBoardDailyRun
type Input = z.infer<typeof turnOffInsightDailyRunInputSchema>; // ../contract/src/insight-daily-run.ts:352
// Output: inline, ../contract/src/insight.trpc.ts:99
type Output = unknown;

// insights.runBoardDailyRunNow
type Input = z.infer<typeof runInsightDailyRunNowInputSchema>; // ../contract/src/insight-daily-run.ts:376
// Output: insightDailyRunRequestedSchema, ../contract/src/insight-daily-run.ts:391
interface Output {
  requestId: string;
  requestedAt: number;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `insight_daily_run` (aggregate `insight_daily_schedule`)

Declared at `src/eventing/insight-daily-run.pipeline.ts:106`. Events: `INSIGHT_DAILY_RUN_EVENT_SCHEMAS`.

| Kind                | Name                                                                     | Handles                                                                                                   | Declared at                                      |
| ------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| command             | `configureSchedule`                                                      | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:114` |
| command             | `turnOffSchedule`                                                        | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:115` |
| command             | `requestScheduleRearm`                                                   | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:116` |
| command             | `requestRun`                                                             | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:117` |
| command             | `recordRunStarted`                                                       | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:119` |
| command             | `settleRun`                                                              | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:120` |
| process manager     | `dailyInsightsSchedule`                                                  | intents `runBoard` (outbox)                                                                               | `src/eventing/insight-daily-run.pipeline.ts:142` |
| process manager     | `dailyInsightsScheduleReconcile`                                         | every 1 h (`INSIGHT_SCHEDULE_RECONCILE_INTERVAL_MS = 60 * 60_000`); intents `reconcileSchedules` (outbox) | `src/eventing/insight-daily-run.pipeline.ts:159` |
| subscriber          | `dailyRunAudit`                                                          | `lw.insight.daily_schedule.run_settled` from [insight](../README.md)                                      | `src/eventing/insight-daily-run.pipeline.ts:122` |
| peer subscriber     | `memberRemoved`                                                          | `lw.organization.member_removed` from [organization](../../organization/README.md)                        | `src/eventing/insight-daily-run.pipeline.ts:130` |
| peer subscriber     | `projectArchived`                                                        | `lw.project.archived` from [project](../../project/README.md)                                             | `src/eventing/insight-daily-run.pipeline.ts:136` |
| retention           | `≈ deps.retention`                                                       | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:111` |
| Postgres projection | `≈ createInsightDailyScheduleProjection({ store: deps.scheduleStore })`  | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:112` |
| Postgres projection | `≈ createInsightRunInFlightProjection({ store: deps.runInFlightStore })` | –                                                                                                         | `src/eventing/insight-daily-run.pipeline.ts:113` |

### Pipeline `insight_processing` (aggregate `insight`)

Declared at `src/eventing/insight.pipeline.ts:46`. Events: `INSIGHT_EVENT_SCHEMAS`.

| Kind                | Name                                                           | Handles | Declared at                           |
| ------------------- | -------------------------------------------------------------- | ------- | ------------------------------------- |
| command             | `fileInsight`                                                  | –       | `src/eventing/insight.pipeline.ts:54` |
| command             | `renewInsight`                                                 | –       | `src/eventing/insight.pipeline.ts:55` |
| command             | `markInsightSeen`                                              | –       | `src/eventing/insight.pipeline.ts:56` |
| command             | `archiveInsight`                                               | –       | `src/eventing/insight.pipeline.ts:57` |
| command             | `keepInsight`                                                  | –       | `src/eventing/insight.pipeline.ts:58` |
| command             | `postponeInsight`                                              | –       | `src/eventing/insight.pipeline.ts:59` |
| command             | `actOnInsight`                                                 | –       | `src/eventing/insight.pipeline.ts:60` |
| retention           | `≈ deps.retention`                                             | –       | `src/eventing/insight.pipeline.ts:51` |
| Postgres projection | `≈ createInsightProjection({ store: deps.insightStore })`      | –       | `src/eventing/insight.pipeline.ts:52` |
| Postgres projection | `≈ createInsightReaderProjection({ store: deps.readerStore })` | –       | `src/eventing/insight.pipeline.ts:53` |

### Tasks

Run by the tasks process, before serve.

| Task                        | Class                        | Declared at                                      |
| --------------------------- | ---------------------------- | ------------------------------------------------ |
| `insight-daily-run-request` | `InsightDailyRunRequestTask` | `src/tasks/insight-daily-run-request.task.ts:16` |

## Configuration

| Kind   | Leaf                 | Environment variable                | Declared at                            |
| ------ | -------------------- | ----------------------------------- | -------------------------------------- |
| config | `dailyRunTurnWaitMs` | `INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS` | `../contract/src/insight.config.ts:27` |

<!-- readme:generated:end -->
