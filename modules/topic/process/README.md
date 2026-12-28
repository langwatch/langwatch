# @langwatch/topic-process

The server half of [topic](../README.md). A project's conversation topics, and what the last topic-clustering run did.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("topic").withRepositories(topicRepositories).withApi(TopicModule).withTransports(topicTrpcTransport).withEventing(topicClusteringEventing).withMigrations(…)`, `src/topic.module.ts:12`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`TopicApi`)

The project's conversation topics, and what the last clustering run did.

Peers call these through the token, declared at `../contract/src/topic.ts:275`; nothing else in this package is public.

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

The project's default topic evaluation, moved or adopted; none before (ADR-266).

```typescript
findDefaultEvaluations(input: TopicProjectInput): Promise<TopicDefaultEvaluation[]>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `topics`

Contract `../contract/src/topic.trpc.ts:26`, router `src/transport/topic.trpc.ts:23`.

| Procedure                            | Kind  | Gate                      | Input                                      | Output                                |
| ------------------------------------ | ----- | ------------------------- | ------------------------------------------ | ------------------------------------- |
| `topics.getAll`                      | query | Permission `traces:view`  | `topicProjectScopeSchema`                  | inline                                |
| `topics.getTopicCounts`              | query | Permission `traces:view`  | `traceFilterInputSchema`                   | `namedTopicCountsSchema`              |
| `topics.getClusteringStatus`         | query | Permission `project:view` | `topicProjectScopeSchema`                  | `topicClusteringStatusSchema`         |
| `topics.getClusteringRunHistory`     | query | Permission `project:view` | `topicProjectScopeSchema`                  | inline                                |
| `topics.getClusteringRunHistoryPage` | query | Permission `project:view` | `topicClusteringRunHistoryPageInputSchema` | `topicClusteringRunHistoryPageSchema` |

```typescript
// topics.getAll
// Input: topicProjectScopeSchema, ../contract/src/topic.trpc.ts:24
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/topic.trpc.ts:29
type Output = {
  id: string;
  name: string;
  parentId: string | null;
  automaticallyGenerated: boolean;
}[];

// topics.getTopicCounts
type Input = z.infer<typeof traceFilterInputSchema>; // ../../trace/contract/src/traces.trpc.ts:139
type Output = z.infer<typeof namedTopicCountsSchema>; // ../contract/src/topic.ts:227

// topics.getClusteringStatus
type Input = z.infer<typeof topicProjectScopeSchema>; // ../contract/src/topic.trpc.ts:24
type Output = z.infer<typeof topicClusteringStatusSchema>; // ../contract/src/topic.ts:143

// topics.getClusteringRunHistory
type Input = z.infer<typeof topicProjectScopeSchema>; // ../contract/src/topic.trpc.ts:24
// Output: topicClusteringRunHistoryEntrySchema.array() (inline, ../contract/src/topic.trpc.ts:42)

// topics.getClusteringRunHistoryPage
// Input: topicClusteringRunHistoryPageInputSchema, ../contract/src/topic.ts:186
interface Input {
  projectId: string;
  cursor?: string;
  limit?: number;
}
type Output = z.infer<typeof topicClusteringRunHistoryPageSchema>; // ../contract/src/topic.ts:211
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `topic_clustering_processing` (aggregate `topic_clustering`)

Declared at `src/eventing/topic-clustering-processing.pipeline.ts:80`. Events: `TopicClusteringRequestedEventSchema`, `TopicClusteringRunStartedEventSchema`, `TopicClusteringRunCompletedEventSchema`, `TopicClusteringRunFailedEventSchema`, `TopicClusteringTopicsRecordedEventSchema`.

| Kind                | Name                                                                                           | Handles                                                                                                      | Declared at                                                |
| ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| command             | `recordTopics`                                                                                 | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:104` |
| process manager     | `topicClustering`                                                                              | intents `run`                                                                                                | `src/eventing/topic-clustering-processing.pipeline.ts:114` |
| process manager     | `topicClusteringSeed`                                                                          | every 1 h (`TOPIC_CLUSTERING_SEED_INTERVAL_MS = 60 * 60 * 1000`); intents `seedSchedules`, `seedTopicModels` | `src/eventing/topic-clustering-processing.pipeline.ts:115` |
| peer subscriber     | `topicDefaultEvaluationAssignment`                                                             | `lw.evaluation.reported` from [evaluation](../../evaluation/README.md)                                       | `src/eventing/topic-clustering-processing.pipeline.ts:125` |
| Postgres projection | `≈ TopicClusteringRunStatusFoldProjection.create({ store: deps.topicClusteringRunStatusStore…` | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:93`  |
| Postgres projection | `≈ TopicClusteringRunHistoryFoldProjection.create({ store: deps.topicClusteringRunHistorySto…` | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:98`  |
| Postgres projection | `≈ TopicModelFoldProjection.create({ store: deps.topicModelStore })`                           | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:103` |
| lane aliases        | `≈ RETIRED_LANES`                                                                              | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:144` |
| retention           | `≈ deps.retention`                                                                             | –                                                                                                            | `src/eventing/topic-clustering-processing.pipeline.ts:145` |

## Configuration

| Kind   | Leaf            | Environment variable    | Declared at                         |
| ------ | --------------- | ----------------------- | ----------------------------------- |
| config | `nlpServiceUrl` | `LANGWATCH_NLP_SERVICE` | `../contract/src/topic.config.ts:5` |

<!-- readme:generated:end -->
