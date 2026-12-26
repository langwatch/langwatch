# @langwatch/topic-process

The server half of [topic](../README.md). A project's conversation topics, and what the last topic-clustering run did.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("topic").withRepositories(topicRepositories).withApi(TopicModule).withTransports(topicTrpcTransport).withEventing(topicClusteringEventing).withTasks(…).withMigrations(…)`, `src/topic.module.ts:12`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`TopicApi`)

The project's conversation topics, and what the last clustering run did.

Peers call these through the token, declared at `../contract/src/topic.ts:312`; nothing else in this package is public.

#### `getAll`

```typescript
getAll(input: TopicProjectInput): Promise<Topic[]>;
```

#### `getNamesByIds`

```typescript
getNamesByIds(input: TopicNamesInput): Promise<Map<string, string>>;
```

#### `getClusteringStatus`

```typescript
getClusteringStatus(input: TopicProjectInput): Promise<TopicClusteringStatus>;
```

#### `getClusteringRunHistory`

```typescript
getClusteringRunHistory(input: TopicProjectInput): Promise<TopicClusteringRunHistoryEntry[]>;
```

#### `getClusteringRunHistoryPage`

The same retained history a page at a time, newest first, beside the full read.

```typescript
getClusteringRunHistoryPage(input: TopicClusteringRunHistoryPageInput): Promise<TopicClusteringRunHistoryPage>;
```

#### `requestClustering`

Asks the project's clustering process for a run; ports main's `requestClustering`.

```typescript
requestClustering(input: TopicClusteringRequestInput): Promise<void>;
```

#### `findHealth`

Each asked project's topic health for a staff investigation, in the order asked.

```typescript
findHealth(input: TopicHealthInput): Promise<TopicHealth[]>;
```

#### `clusterWindow`

Groups one online evaluation window's texts into its topics (ADR-262).

```typescript
clusterWindow(input: TopicWindowClusteringInput & { signal?: TopicWindowSignal }): Promise<TopicWindowClusteringResult>;
```

#### `findDefaultEvaluations`

The project's default topic evaluation, once the move created one; none before (ADR-266).

```typescript
findDefaultEvaluations(input: TopicProjectInput): Promise<TopicDefaultEvaluation[]>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `topics`

Contract `../contract/src/topic.trpc.ts:27`, router `src/transport/topic.trpc.ts:33`.

| Procedure                            | Kind     | Gate                        | Input                                      | Output                                |
| ------------------------------------ | -------- | --------------------------- | ------------------------------------------ | ------------------------------------- |
| `topics.getAll`                      | query    | Permission `traces:view`    | `topicProjectScopeSchema`                  | inline                                |
| `topics.getTopicCounts`              | query    | Permission `traces:view`    | `traceFilterInputSchema`                   | `namedTopicCountsSchema`              |
| `topics.getClusteringStatus`         | query    | Permission `project:view`   | `topicProjectScopeSchema`                  | `topicClusteringStatusSchema`         |
| `topics.getClusteringRunHistory`     | query    | Permission `project:view`   | `topicProjectScopeSchema`                  | inline                                |
| `topics.getClusteringRunHistoryPage` | query    | Permission `project:view`   | `topicClusteringRunHistoryPageInputSchema` | `topicClusteringRunHistoryPageSchema` |
| `topics.triggerTopicClustering`      | mutation | Permission `project:update` | `topicProjectScopeSchema`                  | `topicClusteringTriggerResultSchema`  |

```typescript
// topics.getAll
// Input: topicProjectScopeSchema, ../contract/src/topic.trpc.ts:25
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/topic.trpc.ts:30
type Output = {
  id: string;
  name: string;
  parentId: string | null;
  automaticallyGenerated: boolean;
}[];

// topics.getTopicCounts
type Input = z.infer<typeof traceFilterInputSchema>; // ../../trace/contract/src/traces.trpc.ts:139
type Output = z.infer<typeof namedTopicCountsSchema>; // ../contract/src/topic.ts:264

// topics.getClusteringStatus
type Input = z.infer<typeof topicProjectScopeSchema>; // ../contract/src/topic.trpc.ts:25
type Output = z.infer<typeof topicClusteringStatusSchema>; // ../contract/src/topic.ts:160

// topics.getClusteringRunHistory
type Input = z.infer<typeof topicProjectScopeSchema>; // ../contract/src/topic.trpc.ts:25
// Output: topicClusteringRunHistoryEntrySchema.array() (inline, ../contract/src/topic.trpc.ts:43)

// topics.getClusteringRunHistoryPage
// Input: topicClusteringRunHistoryPageInputSchema, ../contract/src/topic.ts:203
interface Input {
  projectId: string;
  cursor?: string;
  limit?: number;
}
type Output = z.infer<typeof topicClusteringRunHistoryPageSchema>; // ../contract/src/topic.ts:228

// topics.triggerTopicClustering
type Input = z.infer<typeof topicProjectScopeSchema>; // ../contract/src/topic.trpc.ts:25
type Output = z.infer<typeof topicClusteringTriggerResultSchema>; // ../contract/src/topic.ts:248
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `topic_clustering_processing` (aggregate `topic_clustering`)

Declared at `src/eventing/topic-clustering-processing.pipeline.ts:94`. Events: `TopicClusteringRequestedEventSchema`, `TopicClusteringRunStartedEventSchema`, `TopicClusteringRunCompletedEventSchema`, `TopicClusteringRunFailedEventSchema`, `TopicClusteringTopicsRecordedEventSchema`.

| Kind                | Name                                                                                           | Handles                                                                                                      | Declared at                                                |
| ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| command             | `requestClustering`                                                                            | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:118` |
| command             | `recordClusteringRunStarted`                                                                   | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:119` |
| command             | `recordClusteringRunCompleted`                                                                 | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:120` |
| command             | `recordClusteringRunFailed`                                                                    | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:121` |
| command             | `recordTopics`                                                                                 | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:122` |
| process manager     | `topicClustering`                                                                              | intents `run` (outbox)                                                                                       | `src/eventing/topic-clustering-processing.pipeline.ts:132` |
| process manager     | `topicClusteringSeed`                                                                          | every 1 h (`TOPIC_CLUSTERING_SEED_INTERVAL_MS = 60 * 60 * 1000`); intents `seedSchedules`, `seedTopicModels` | `src/eventing/topic-clustering-processing.pipeline.ts:133` |
| peer subscriber     | `topicClusteringFirstTraceBootstrap`                                                           | `lw.trace.first_trace_recorded` from [trace](../../trace/README.md)                                          | `src/eventing/topic-clustering-processing.pipeline.ts:142` |
| peer subscriber     | `topicClusteringTraceReceivedBootstrap`                                                        | `lw.trace.trace_received` from [trace](../../trace/README.md)                                                | `src/eventing/topic-clustering-processing.pipeline.ts:147` |
| peer subscriber     | `topicDefaultEvaluationAssignment`                                                             | `lw.evaluation.reported` from [evaluation](../../evaluation/README.md)                                       | `src/eventing/topic-clustering-processing.pipeline.ts:153` |
| Postgres projection | `≈ TopicClusteringRunStatusFoldProjection.create({ store: deps.topicClusteringRunStatusStore…` | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:107` |
| Postgres projection | `≈ TopicClusteringRunHistoryFoldProjection.create({ store: deps.topicClusteringRunHistorySto…` | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:112` |
| Postgres projection | `≈ TopicModelFoldProjection.create({ store: deps.topicModelStore })`                           | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:117` |
| retention           | `≈ deps.retention`                                                                             | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:171` |

### Tasks

Run by the tasks process, before serve.

| Task                   | Class                    | Declared at                                 |
| ---------------------- | ------------------------ | ------------------------------------------- |
| `topic-clustering-run` | `TopicClusteringRunTask` | `src/tasks/topic-clustering-run.task.ts:10` |

## Configuration

| Kind   | Leaf            | Environment variable    | Declared at                         |
| ------ | --------------- | ----------------------- | ----------------------------------- |
| config | `nlpServiceUrl` | `LANGWATCH_NLP_SERVICE` | `../contract/src/topic.config.ts:5` |

<!-- readme:generated:end -->
