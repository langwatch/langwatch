# @langwatch/evaluation-process

The server half of [evaluation](../README.md). Evaluations: running evaluators against traces, the evaluation runs that record their results, and the evaluator lists peers read.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("evaluation").withRepositories(evaluationRepositories).withChannels(evaluationChannels).withApi(EvaluationModule).withTransports(evaluationTrpcTransport, evaluationsLegacyRest, onlineEvaluationEstimateRest).provideMiddlewareContext(…).withEventing(evaluationProcessingEventing).withEventing(evaluationLifecycleEventing).withEventing(evaluationMicrobatchEventing).withEventing(evaluationBatchEventing).withEventing(evaluationProviderSpendEventing).withEventing(evaluationBacktestEventing).withMigrations(…).withIdIndexes(EVALUATION_ID_INDEXES, …).withIdIndexes(EVALUATION_SECOND_ID_INDEXES, …)`, `src/evaluation.module.ts:29`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`EvaluationApi`)

The complete callable Evaluation capability shared by process peers.

Peers call these through the token, declared at `../contract/src/evaluation.api.ts:99`; nothing else in this package is public.

#### `listEvaluators`

Every evaluator, with what this install and this project are missing for it.

```typescript
listEvaluators(input: EvaluationProjectScope): Promise<EvaluatorCatalogue>;
```

#### `listCustomEvaluators`

The project's own workflow-backed evaluators.

```typescript
listCustomEvaluators(input: EvaluationProjectScope): Promise<CustomEvaluator[]>;
```

#### `runTraceEvaluation`

Scores one stored trace now, and reports the verdict onto the pipeline.

```typescript
runTraceEvaluation(input: RunTraceEvaluationInput, by: Readonly<{ id: string }>): Promise<EvaluationRunOutcome>;
```

#### `testOnlineEvaluation`

Runs an unsaved online evaluation on a few recent traces its query matches, as the member; reports nothing and writes each priced call as an EVALUATION_TEST cost row (ADR-244).

```typescript
testOnlineEvaluation(input: OnlineEvaluationTestInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationTestResult>;
```

#### `backtestOnlineEvaluation`

Runs an unsaved online evaluation on a dataset's first rows as the member; reports nothing.

```typescript
backtestOnlineEvaluation(options: { input: OnlineEvaluationBacktestInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationBacktestResult>;
```

#### `backtestOnlineEvaluationOnTraces`

Runs an unsaved online evaluation on the latest past traces its query matched, as the member, each verdict set beside the saved evaluation's stored one; reports nothing.

```typescript
backtestOnlineEvaluationOnTraces(options: { input: OnlineEvaluationTraceBacktestInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationTraceBacktestResult>;
```

#### `startOnlineEvaluationBacktestRun`

Starts a backtest the worker judges a page at a time, and answers with its id (ADR-284).

```typescript
startOnlineEvaluationBacktestRun(options: { input: OnlineEvaluationBacktestRunStartInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationBacktestRunStarted>;
```

#### `stopOnlineEvaluationBacktestRun`

Asks a background backtest to end before its next page.

```typescript
stopOnlineEvaluationBacktestRun(input: OnlineEvaluationBacktestRunStopInput): Promise<OnlineEvaluationBacktestRunStopRequested>;
```

#### `getOnlineEvaluationBacktestRun`

An evaluation's latest background backtest with its progress, as the member may see it.

```typescript
getOnlineEvaluationBacktestRun(options: { input: OnlineEvaluationBacktestRunFindInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationBacktestRunFound>;
```

#### `listOnlineEvaluationBacktestRunRows`

A page of a background backtest's judged rows, as the member may see them.

```typescript
listOnlineEvaluationBacktestRunRows(options: { input: OnlineEvaluationBacktestRunRowsInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationBacktestRunRows>;
```

#### `previewOnlineEvaluationTest`

The traces a test of the draft's query would run on, as the member; no judge runs.

```typescript
previewOnlineEvaluationTest(options: { input: OnlineEvaluationTestPreviewInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationTestPreview>;
```

#### `warmupEvaluators`

Nudges the evaluator runtime ahead of a run.

```typescript
warmupEvaluators(input: WarmupEvaluatorsInput): Promise<EvaluationWarmup>;
```

#### `executeForTrace`

```typescript
executeForTrace(input: ExecuteEvaluationCommand): Promise<EvaluationExecutionResult>;
```

#### `upsertRun`

```typescript
upsertRun(input: UpsertEvaluationRunCommand): Promise<void>;
```

#### `upsertRuns`

```typescript
upsertRuns(input: UpsertEvaluationRunCommand[]): Promise<void>;
```

#### `getRunByEvaluationId`

```typescript
getRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData>;
```

#### `findRunByEvaluationId`

```typescript
findRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData | null>;
```

#### `findRunsByTraceId`

```typescript
findRunsByTraceId(input: EvaluationRunsByTraceQuery): Promise<EvaluationRunData[]>;
```

#### `resolveRunInputs`

One run's inputs, offloaded ones read back, for a job acting as the project (an automation writing a dataset row); empty when the run or its inputs are gone. Members read `findInputs`.

```typescript
resolveRunInputs(input: EvaluationRunLookup): Promise<Record<string, unknown>>;
```

#### `listEvaluationOutcomes`

A page of one project's finished evaluations on a trace, oldest first; for backfills.

```typescript
listEvaluationOutcomes(input: EvaluationOutcomesQuery): Promise<EvaluationOutcomePage>;
```

#### `findInputs`

Read through the proof; the preview when only the preview was kept; null when none are stored or the viewer may not read content.

```typescript
findInputs(input: EvaluationInputsQuery & { authorization: Authorization; userId: string | null }): Promise<EvaluationInputs>;
```

#### `getMonitorPerformance`

```typescript
getMonitorPerformance(input: MonitorPerformanceQuery): Promise<OnlineEvaluationPerformance[]>;
```

#### `findMonitorPerformance`

The seven-day trend of every monitor the project has; none when it has no monitors.

```typescript
findMonitorPerformance(input: MonitorPerformanceForProjectInput): Promise<OnlineEvaluationPerformance[]>;
```

#### `estimateOnlineEvaluationCost`

Matched traces, judge calls and cost a day of a draft online evaluation (ADR-243), counted with what the member or the API key asking may read.

```typescript
estimateOnlineEvaluationCost(input: OnlineEvaluationEstimateInput, by: OnlineEvaluationEstimateReader): Promise<OnlineEvaluationEstimate>;
```

#### `listOnlineEvaluationSummaries`

Runs, result and cost a day of every online evaluation over the last seven days (ADR-245).

```typescript
listOnlineEvaluationSummaries(input: OnlineEvaluationSummariesInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationSummaries>;
```

#### `getOnlineEvaluationResults`

One online evaluation's results over a window, split by evaluator version (ADR-245).

```typescript
getOnlineEvaluationResults(input: OnlineEvaluationResultsInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationResults>;
```

#### `listOnlineEvaluationLatestResults`

One online evaluation's newest results in a window, newest first (ADR-245).

```typescript
listOnlineEvaluationLatestResults(input: OnlineEvaluationLatestResultsInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationLatestResults>;
```

#### `listOnlineEvaluationBatches`

A batch-level online evaluation's windows, newest first, with N of M judged (ADR-261).

```typescript
listOnlineEvaluationBatches(input: OnlineEvaluationBatchesInput): Promise<OnlineEvaluationBatches>;
```

#### `listOnlineEvaluationTopics`

A topic clustering evaluation's topics over a window, with the share resolved (ADR-262).

```typescript
listOnlineEvaluationTopics(input: OnlineEvaluationTopicsInput): Promise<OnlineEvaluationTopics>;
```

#### `countEvaluatorOutcomes`

Online evaluator runs scheduled in `[since, until)` per project: counts and codes only.

```typescript
countEvaluatorOutcomes(input: EvaluatorOutcomeCountQuery): Promise<EvaluatorOutcomeCount[]>;
```

#### `countEvaluatorUsageByType`

Every tenant's runs in `[since, until)` per evaluator type, busiest first (ADR-202).

```typescript
countEvaluatorUsageByType(input: EvaluatorTypeUsageQuery): Promise<EvaluatorTypeUsage[]>;
```

#### `countEvaluatorVersionCoverage`

Every tenant's runs in `[since, until)` per evaluator type, with and without a version.

```typescript
countEvaluatorVersionCoverage(input: EvaluatorTypeUsageQuery): Promise<EvaluatorVersionCoverageCount>;
```

#### `countEvaluatorRunsByProject`

Every tenant's runs of one evaluator type in `[since, until)` per project, busiest first, up to a cap; `truncated` when more projects ran it.

```typescript
countEvaluatorRunsByProject(input: EvaluatorProjectUsageQuery): Promise<EvaluatorProjectUsageList>;
```

#### `runEvaluator`

Runs one evaluator over one input, and never rejects for a domain reason.

```typescript
runEvaluator(input: RunEvaluatorInput): Promise<SingleEvaluationResult>;
```

#### `checkGuardrail`

Runs one guardrail's evaluator until its deadline or the caller's abort; records its cost.

```typescript
checkGuardrail(input: GuardrailCheckInput): Promise<GuardrailCheckOutcome>;
```

#### `resolveSavedEvaluator`

One saved evaluator, ready to run; throws when no evaluator answers to it.

```typescript
resolveSavedEvaluator(input: SavedEvaluatorLookup): Promise<SavedEvaluatorResolution>;
```

#### `findMonitorBySlug`

One monitor by slug, or null.

```typescript
findMonitorBySlug(input: EvaluationSlugLookup): Promise<EvaluationMonitorSummary | null>;
```

#### `findDatasetBySlug`

One dataset by slug, or null.

```typescript
findDatasetBySlug(input: EvaluationSlugLookup): Promise<EvaluationSlugMatch | null>;
```

#### `findModelForFeature`

The model the project's cascade resolves for one feature key, or null.

```typescript
findModelForFeature(input: EvaluationModelLookup): Promise<string | null>;
```

#### `recordEvaluationCost`

Records what a run of an evaluator cost.

```typescript
recordEvaluationCost(input: EvaluationCostRecord): Promise<EvaluationSlugMatch>;
```

#### `recordDatasetEvaluationRow`

Records one row of a dataset evaluation.

```typescript
recordDatasetEvaluationRow(input: DatasetEvaluationRow): Promise<void>;
```

#### `reportEvaluation`

Reports one verdict onto the evaluation processing pipeline.

```typescript
reportEvaluation(data: ReportEvaluationCommandData): Promise<void>;
```

#### `queueTraceEvaluation`

Queues a trace's online evaluation with the trigger's delay and dedup.

```typescript
queueTraceEvaluation(data: ExecuteEvaluationCommandData): Promise<void>;
```

#### `matchesEvaluationFilters`

The evaluation half of a trigger's legacy filters against a trace's runs.

```typescript
matchesEvaluationFilters(input: { filters: Readonly<Record<string, unknown>>; evaluations: EvaluationRunData[]; }): boolean;
```

#### `requestTopicClustering`

One topic-clustering call to langevals, staging an oversized body; aborts with the signal.

```typescript
requestTopicClustering(input: TopicClusteringRequest): Promise<TopicClusteringOutcome>;
```

#### `detectPii`

One Presidio batch through langevals: main's `/presidio/pii_detection/evaluate` call.

```typescript
detectPii(input: PiiDetectionRequest): Promise<PiiDetectionOutcome>;
```

## REST transport

### `evaluationsLegacyRest`

|             |                                                |
| ----------- | ---------------------------------------------- |
| Declared at | `src/transport/evaluations-legacy.rest.ts:211` |
| Base URL    | none: each route's path is its address         |
| Addressing  | literal                                        |
| Credential  | project                                        |

#### `GET /api/evaluations/list` · `getApiEvaluationsList`

List the built-in evaluators

Public: static evaluator catalogue; the same list for every caller, no project data. Declared at `src/transport/evaluations-legacy.rest.ts:219`.

Answers at `/api/evaluations/list`, `/api/v1/evaluations/list`.

```typescript
// Response: inline, src/transport/evaluations-legacy.rest.ts:226
type Response = unknown;
```

#### `POST /api/evaluations/:evaluator/evaluate` · `postApiEvaluationsByEvaluatorEvaluate`

Run an evaluator

Permission `evaluations:create`. Declared at `src/transport/evaluations-legacy.rest.ts:247`.

Answers at `/api/evaluations/:evaluator/evaluate`, `/api/v1/evaluations/:evaluator/evaluate`.

```typescript
// Params: evaluatorParamsSchema, ../contract/src/evaluation-legacy.schemas.ts:19
interface Params {
  evaluator: string;
}
// Body: inline, src/transport/evaluations-legacy.rest.ts:254
type Body = Record<string, unknown>;
// Response: inline, src/transport/evaluations-legacy.rest.ts:259
type Response = unknown;
```

#### `POST /api/evaluations/:evaluator/:subpath/evaluate` · `postApiEvaluationsByEvaluatorBySubpathEvaluate`

Run a namespaced evaluator

Permission `evaluations:create`. Declared at `src/transport/evaluations-legacy.rest.ts:287`.

Answers at `/api/evaluations/:evaluator/:subpath/evaluate`, `/api/v1/evaluations/:evaluator/:subpath/evaluate`.

```typescript
// Params: namespacedEvaluatorParamsSchema, ../contract/src/evaluation-legacy.schemas.ts:29
interface Params {
  evaluator: string;
  subpath: string;
}
// Body: inline, src/transport/evaluations-legacy.rest.ts:297
type Body = Record<string, unknown>;
// Response: inline, src/transport/evaluations-legacy.rest.ts:302
type Response = unknown;
```

#### `POST /api/guardrails/:evaluator/evaluate` · `postApiGuardrailsByEvaluatorEvaluate`

Run an evaluator as a guardrail

Permission `evaluations:create`. Declared at `src/transport/evaluations-legacy.rest.ts:330`.

Answers at `/api/guardrails/:evaluator/evaluate`, `/api/v1/guardrails/:evaluator/evaluate`.

```typescript
type Params = z.infer<typeof evaluatorParamsSchema>; // ../contract/src/evaluation-legacy.schemas.ts:19
// Body: inline, src/transport/evaluations-legacy.rest.ts:336
type Body = Record<string, unknown>;
// Response: inline, src/transport/evaluations-legacy.rest.ts:339
type Response = unknown;
```

### `onlineEvaluationEstimateRest`

|             |                                                       |
| ----------- | ----------------------------------------------------- |
| Declared at | `src/transport/online-evaluation-estimate.rest.ts:23` |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors`              |
| Addressing  | dated                                                 |
| Credential  | project                                               |
| Versions    | `2026-08-07`                                          |

#### `POST /estimate` · `postApiMonitorsEstimate`

Count what a query matches

Permission `evaluations:view and traces:view`. Declared at `src/transport/online-evaluation-estimate.rest.ts:28`.

Answers at `/api/monitors/estimate`, `/api/v1/monitors/estimate`; also, undocumented, `/api/monitors/2026-08-07/estimate`, `/api/v1/monitors/2026-08-07/estimate`, `/api/monitors/latest/estimate`, `/api/v1/monitors/latest/estimate`.

```typescript
// Body: inline, src/transport/online-evaluation-estimate.rest.ts:35
interface Body {
  level: "trace" | "conversation" | "batch";
  query: string;
  sample?: number;
  engine: {
    kind: "llm_judge" | "decision" | "agent" | "code" | "query" | "specialised" | "pii";
    model?: string;
    prompt?: string;
    questions?: number;
  };
}
type Response = z.infer<typeof onlineEvaluationEstimateSchema>; // ../contract/src/evaluation-trpc.schemas.ts:544
```

## tRPC transport

### `evaluations`

Contract `../contract/src/evaluation.trpc.ts:56`, router `src/transport/evaluation.trpc.ts:10`.

| Procedure                                         | Kind     | Gate                                                              | Input                                         | Output                                           |
| ------------------------------------------------- | -------- | ----------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------ |
| `evaluations.availableEvaluators`                 | query    | Permission `evaluations:view`                                     | `evaluationProjectScopeSchema`                | `evaluatorCatalogueSchema`                       |
| `evaluations.availableCustomEvaluators`           | query    | Permission `evaluations:view`                                     | `evaluationProjectScopeSchema`                | inline                                           |
| `evaluations.runEvaluation`                       | mutation | Permission `evaluations:create`                                   | `runTraceEvaluationInputSchema`               | `evaluationRunOutcomeSchema`                     |
| `evaluations.testOnlineEvaluation`                | mutation | Permission `evaluations:manage and traces:view`                   | `onlineEvaluationTestInputSchema`             | `onlineEvaluationTestResultSchema`               |
| `evaluations.backtestOnlineEvaluation`            | mutation | Permission `evaluations:manage and datasets:view`                 | `onlineEvaluationBacktestInputSchema`         | `onlineEvaluationBacktestResultSchema`           |
| `evaluations.backtestOnlineEvaluationOnTraces`    | mutation | Permission `evaluations:manage and traces:view`                   | `onlineEvaluationTraceBacktestInputSchema`    | `onlineEvaluationTraceBacktestResultSchema`      |
| `evaluations.startOnlineEvaluationBacktestRun`    | mutation | Permission `evaluations:manage and traces:view and datasets:view` | `onlineEvaluationBacktestRunStartInputSchema` | `onlineEvaluationBacktestRunStartedSchema`       |
| `evaluations.stopOnlineEvaluationBacktestRun`     | mutation | Permission `evaluations:manage`                                   | `onlineEvaluationBacktestRunStopInputSchema`  | `onlineEvaluationBacktestRunStopRequestedSchema` |
| `evaluations.getOnlineEvaluationBacktestRun`      | query    | Permission `evaluations:view`                                     | `onlineEvaluationBacktestRunFindInputSchema`  | `onlineEvaluationBacktestRunFoundSchema`         |
| `evaluations.listOnlineEvaluationBacktestRunRows` | query    | Permission `evaluations:view and datasets:view`                   | `onlineEvaluationBacktestRunRowsInputSchema`  | `onlineEvaluationBacktestRunRowsSchema`          |
| `evaluations.previewOnlineEvaluationTest`         | query    | Permission `evaluations:manage and traces:view`                   | `onlineEvaluationTestPreviewInputSchema`      | `onlineEvaluationTestPreviewSchema`              |
| `evaluations.warmupLambda`                        | mutation | Permission `evaluations:view`                                     | `warmupEvaluatorsInputSchema`                 | `evaluationWarmupSchema`                         |
| `evaluations.getMonitorPerformanceForProject`     | query    | Permission `evaluations:view and analytics:view`                  | `monitorPerformanceForProjectInputSchema`     | inline                                           |
| `evaluations.getEvaluationInputs`                 | query    | Permission `traces:view`                                          | `evaluationInputsInputSchema`                 | `evaluationInputsSchema`                         |
| `evaluations.estimateOnlineEvaluationCost`        | query    | Permission `evaluations:view and traces:view`                     | `onlineEvaluationEstimateInputSchema`         | `onlineEvaluationEstimateSchema`                 |
| `evaluations.listOnlineEvaluationSummaries`       | query    | Permission `evaluations:view`                                     | `onlineEvaluationSummariesInputSchema`        | `onlineEvaluationSummariesSchema`                |
| `evaluations.getOnlineEvaluationResults`          | query    | Permission `evaluations:view`                                     | `onlineEvaluationResultsInputSchema`          | `onlineEvaluationResultsSchema`                  |
| `evaluations.listOnlineEvaluationLatestResults`   | query    | Permission `evaluations:view`                                     | `onlineEvaluationLatestResultsInputSchema`    | `onlineEvaluationLatestResultsSchema`            |
| `evaluations.listOnlineEvaluationBatches`         | query    | Permission `evaluations:view`                                     | `onlineEvaluationBatchesInputSchema`          | `onlineEvaluationBatchesSchema`                  |
| `evaluations.listOnlineEvaluationTopics`          | query    | Permission `evaluations:view`                                     | `onlineEvaluationTopicsInputSchema`           | `onlineEvaluationTopicsSchema`                   |

```typescript
// evaluations.availableEvaluators
// Input: evaluationProjectScopeSchema, ../contract/src/evaluation-trpc.schemas.ts:18
interface Input {
  projectId: string;
}
type Output = z.infer<typeof evaluatorCatalogueSchema>; // ../contract/src/evaluation.responses.ts:53

// evaluations.availableCustomEvaluators
type Input = z.infer<typeof evaluationProjectScopeSchema>; // ../contract/src/evaluation-trpc.schemas.ts:18
// Output: inline, ../contract/src/evaluation.trpc.ts:69
type Output = {
  id: string;
  name: string;
  versions: Record<string, unknown>[];
  [key: string]: unknown;
}[];

// evaluations.runEvaluation
type Input = z.infer<typeof runTraceEvaluationInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:85
type Output = z.infer<typeof evaluationRunOutcomeSchema>; // ../contract/src/evaluation.responses.ts:70

// evaluations.testOnlineEvaluation
type Input = z.infer<typeof onlineEvaluationTestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:208
type Output = z.infer<typeof onlineEvaluationTestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:297

// evaluations.backtestOnlineEvaluation
type Input = z.infer<typeof onlineEvaluationBacktestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:325
type Output = z.infer<typeof onlineEvaluationBacktestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:363

// evaluations.backtestOnlineEvaluationOnTraces
type Input = z.infer<typeof onlineEvaluationTraceBacktestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:388
type Output = z.infer<typeof onlineEvaluationTraceBacktestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:433

// evaluations.startOnlineEvaluationBacktestRun
type Input = z.infer<typeof onlineEvaluationBacktestRunStartInputSchema>; // ../contract/src/online-evaluation-backtest-run.schemas.ts:53
// Output: onlineEvaluationBacktestRunStartedSchema, ../contract/src/online-evaluation-backtest-run.schemas.ts:67
interface Output {
  backtestId: string;
  total: number;
}

// evaluations.stopOnlineEvaluationBacktestRun
// Input: onlineEvaluationBacktestRunStopInputSchema, ../contract/src/online-evaluation-backtest-run.schemas.ts:185
interface Input {
  projectId: string;
  backtestId: string;
}
// Output: onlineEvaluationBacktestRunStopRequestedSchema, ../contract/src/online-evaluation-backtest-run.schemas.ts:195
interface Output {
  requested: true;
}

// evaluations.getOnlineEvaluationBacktestRun
// Input: onlineEvaluationBacktestRunFindInputSchema, ../contract/src/online-evaluation-backtest-run.schemas.ts:85
interface Input {
  projectId: string;
  monitorId: string | null;
  backtestId?: string;
}
type Output = z.infer<typeof onlineEvaluationBacktestRunFoundSchema>; // ../contract/src/online-evaluation-backtest-run.schemas.ts:124

// evaluations.listOnlineEvaluationBacktestRunRows
// Input: onlineEvaluationBacktestRunRowsInputSchema, ../contract/src/online-evaluation-backtest-run.schemas.ts:141
interface Input {
  projectId: string;
  backtestId: string;
  only?: "all" | "disagrees";
  page?: number;
}
type Output = z.infer<typeof onlineEvaluationBacktestRunRowsSchema>; // ../contract/src/online-evaluation-backtest-run.schemas.ts:175

// evaluations.previewOnlineEvaluationTest
type Input = z.infer<typeof onlineEvaluationTestPreviewInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:236
type Output = z.infer<typeof onlineEvaluationTestPreviewSchema>; // ../contract/src/evaluation-trpc.schemas.ts:264

// evaluations.warmupLambda
// Input: warmupEvaluatorsInputSchema, ../contract/src/evaluation-trpc.schemas.ts:96
interface Input {
  projectId: string;
  count?: number;
}
// Output: evaluationWarmupSchema, ../contract/src/evaluation.responses.ts:76
interface Output {
  success: boolean;
  count: number;
}

// evaluations.getMonitorPerformanceForProject
// Input: monitorPerformanceForProjectInputSchema, ../contract/src/evaluation.performance.ts:86
interface Input {
  projectId: string;
  timeZone?: string;
}
// Output: onlineEvaluationPerformanceSchema.array() (inline, ../contract/src/evaluation.trpc.ts:148)

// evaluations.getEvaluationInputs
// Input: evaluationInputsInputSchema, ../contract/src/evaluation-trpc.schemas.ts:32
interface Input {
  projectId: string;
  evaluationId: string;
  tenantId?: string;
}
// Output: evaluationInputsSchema, ../contract/src/evaluation-trpc.schemas.ts:42
type Output =
  | {
      previewOnly: true;
      preview: string;
      truncated: boolean;
    }
  | Record<string, unknown>
  | null;

// evaluations.estimateOnlineEvaluationCost
// Input: onlineEvaluationEstimateInputSchema, ../contract/src/evaluation-trpc.schemas.ts:488
interface Input {
  projectId: string;
  level: "trace" | "conversation" | "batch";
  query: string;
  sample?: number;
  engine: {
    kind: "llm_judge" | "decision" | "agent" | "code" | "query" | "specialised" | "pii";
    model?: string;
    prompt?: string;
    questions?: number;
  };
}
type Output = z.infer<typeof onlineEvaluationEstimateSchema>; // ../contract/src/evaluation-trpc.schemas.ts:544

// evaluations.listOnlineEvaluationSummaries
// Input: onlineEvaluationSummariesInputSchema, ../contract/src/evaluation.performance.ts:176
interface Input {
  projectId: string;
  timeZone?: string;
}
type Output = z.infer<typeof onlineEvaluationSummariesSchema>; // ../contract/src/evaluation.performance.ts:188

// evaluations.getOnlineEvaluationResults
// Input: onlineEvaluationResultsInputSchema, ../contract/src/evaluation.performance.ts:217
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  timeZone?: string;
}
type Output = z.infer<typeof onlineEvaluationResultsSchema>; // ../contract/src/evaluation.performance.ts:274

// evaluations.listOnlineEvaluationLatestResults
// Input: onlineEvaluationLatestResultsInputSchema, ../contract/src/evaluation.performance.ts:305
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  limit?: number;
}
type Output = z.infer<typeof onlineEvaluationLatestResultsSchema>; // ../contract/src/evaluation.performance.ts:345

// evaluations.listOnlineEvaluationBatches
// Input: onlineEvaluationBatchesInputSchema, ../contract/src/evaluation.performance.ts:358
interface Input {
  projectId: string;
  monitorId: string;
  limit?: number;
}
type Output = z.infer<typeof onlineEvaluationBatchesSchema>; // ../contract/src/evaluation.performance.ts:406

// evaluations.listOnlineEvaluationTopics
// Input: onlineEvaluationTopicsInputSchema, ../contract/src/evaluation.performance.ts:439
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  outcomeMonitorId?: string;
}
type Output = z.infer<typeof onlineEvaluationTopicsSchema>; // ../contract/src/evaluation.performance.ts:497
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `evaluation_backtest` (aggregate `evaluation_backtest`)

Declared at `src/eventing/evaluation-backtest.pipeline.ts:84`. Events: `evaluationBacktestStartedEventSchema`, `evaluationBacktestPageJudgedEventSchema`, `evaluationBacktestStopRequestedEventSchema`, `evaluationBacktestFinishedEventSchema`.

| Kind                | Name                                                 | Handles                                | Declared at                                        |
| ------------------- | ---------------------------------------------------- | -------------------------------------- | -------------------------------------------------- |
| command             | `startBacktest`                                      | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:95`  |
| command             | `recordBacktestPage`                                 | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:96`  |
| command             | `requestBacktestStop`                                | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:97`  |
| command             | `recordBacktestFinished`                             | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:98`  |
| process manager     | `evaluationBacktest`                                 | intents `finish`, `judgePage` (outbox) | `src/eventing/evaluation-backtest.pipeline.ts:99`  |
| Postgres projection | `≈ evaluationBacktestRunProjection({ store: runs })` | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:94`  |
| retention           | `≈ retention`                                        | –                                      | `src/eventing/evaluation-backtest.pipeline.ts:117` |

### Pipeline `evaluation_batch` (aggregate `global`)

Declared at `src/eventing/evaluation-batch.pipeline.ts:55`.

| Kind            | Name                      | Handles                                                                                | Declared at                                    |
| --------------- | ------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| command         | –                         | –                                                                                      | `src/eventing/evaluation-batch.pipeline.ts:61` |
| process manager | `onlineEvaluationBatch`   | every 1 min (`BATCH_CLOCK_EVERY_MS = BATCH_TICK_MS`); intents `prune`, `tick` (outbox) | `src/eventing/evaluation-batch.pipeline.ts:74` |
| process manager | `evaluationStuckRunSweep` | every 15 min (`STUCK_RUN_SWEEP_EVERY_MS = 15 * 60 * 1000`); intents `sweep` (outbox)   | `src/eventing/evaluation-batch.pipeline.ts:89` |

### Pipeline `evaluation_lifecycle` (aggregate `evaluation_lifecycle`)

Declared at `src/eventing/evaluation-lifecycle.pipeline.ts:83`. Events: `evaluationRanEventSchema`, `evaluationLifecycleCompletedEventSchema`, `evaluationMonitorErrorRateExceededEventSchema`, `evaluationOnlineEvaluationCappedEventSchema`, `evaluationOnlineEvaluationResumedEventSchema`, `evaluationTraceRowsErasedEventSchema`, `evaluationTraceRowsEraseFailedEventSchema`, `evaluationBatchWindowSettledEventSchema`.

| Kind            | Name                                 | Handles                                                              | Declared at                                         |
| --------------- | ------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------- |
| command         | `recordEvaluationRan`                | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:97`  |
| command         | `recordEvaluationLifecycleCompleted` | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:98`  |
| command         | `recordMonitorErrorRateExceeded`     | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:99`  |
| command         | `recordOnlineEvaluationCapped`       | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:100` |
| command         | `recordOnlineEvaluationResumed`      | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:101` |
| command         | `recordTraceRowsErased`              | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:102` |
| command         | `recordTraceRowsEraseFailed`         | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:103` |
| command         | `recordBatchWindowSettled`           | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:104` |
| peer subscriber | `eraseTraceRows`                     | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/evaluation-lifecycle.pipeline.ts:107` |
| retention       | `≈ retention`                        | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:119` |

### Pipeline `evaluation_microbatch` (aggregate `global`)

Declared at `src/eventing/evaluation-microbatch.pipeline.ts:49`.

| Kind            | Name                         | Handles                                                                                          | Declared at                                         |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| command         | –                            | –                                                                                                | `src/eventing/evaluation-microbatch.pipeline.ts:55` |
| process manager | `onlineEvaluationMicrobatch` | every 1 min (`MICROBATCH_CLOCK_EVERY_MS = MICROBATCH_TICK_MS`); intents `prune`, `tick` (outbox) | `src/eventing/evaluation-microbatch.pipeline.ts:71` |

### Pipeline `evaluation_processing` (aggregate `evaluation`)

Declared at `src/eventing/evaluation-processing-definition.pipeline.ts:205`. Events: `evaluationScheduledEventSchema`, `evaluationStartedEventSchema`, `evaluationCompletedEventSchema`, `evaluationReportedEventSchema`, `evaluationAttemptFailedEventSchema`.

| Kind                       | Name                                                                                           | Handles                                                                      | Declared at                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| command                    | –                                                                                              | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:240` |
| command                    | –                                                                                              | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:253` |
| command                    | `completeEvaluation`                                                                           | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:262` |
| command                    | –                                                                                              | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:265` |
| subscriber                 | `lifecycleCompletedDrain`                                                                      | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:233` |
| peer subscriber            | `traceEvaluationTrigger`                                                                       | `lw.obs.trace.span_received` from [trace](../../trace/README.md)             | `src/eventing/evaluation-processing-definition.pipeline.ts:279` |
| peer subscriber            | `traceOriginEvaluationTrigger`                                                                 | `lw.obs.trace.origin_resolved` from [trace](../../trace/README.md)           | `src/eventing/evaluation-processing-definition.pipeline.ts:300` |
| peer subscriber            | `traceCustomEvaluationSync`                                                                    | `lw.obs.trace.span_received` from [trace](../../trace/README.md)             | `src/eventing/evaluation-processing-definition.pipeline.ts:316` |
| peer subscriber            | `traceCollectorEvaluation`                                                                     | `lw.trace.collector_evaluation_received` from [trace](../../trace/README.md) | `src/eventing/evaluation-processing-definition.pipeline.ts:340` |
| peer subscriber            | `logEvaluationResult`                                                                          | `lw.obs.log.record_received` from [log](../../log/README.md)                 | `src/eventing/evaluation-processing-definition.pipeline.ts:346` |
| ClickHouse fold projection | `≈ EvaluationRunFoldProjection.create({ store: this.deps.evalRunStore, })`                     | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:218` |
| ClickHouse fold projection | `≈ EvaluationAnalyticsFoldProjection.create({ store: this.deps.evaluationAnalyticsStore, })`   | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:223` |
| ClickHouse map projection  | `≈ EvaluationAnalyticsRollupMapProjection.create({ store: this.deps.evaluationAnalyticsRollu…` | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:228` |

### Pipeline `evaluation_provider_spend` (aggregate `evaluation_provider_usage`)

Declared at `src/eventing/evaluation-provider-spend.pipeline.ts:50`. Events: `evaluationUsageWriteRequestedEventSchema`.

| Kind            | Name                          | Handles                                 | Declared at                                             |
| --------------- | ----------------------------- | --------------------------------------- | ------------------------------------------------------- |
| command         | `requestEvaluationUsageWrite` | –                                       | `src/eventing/evaluation-provider-spend.pipeline.ts:55` |
| process manager | `evaluationProviderSpend`     | intents `writeEvaluationUsage` (outbox) | `src/eventing/evaluation-provider-spend.pipeline.ts:56` |

## Configuration

| Kind   | Leaf                             | Environment variable                       | Declared at                               |
| ------ | -------------------------------- | ------------------------------------------ | ----------------------------------------- |
| secret | `openAi`                         | `OPENAI_API_KEY`                           | `src/app/evaluation.app.ts:468`           |
| secret | `nlpInternal`                    | `LANGWATCH_NLP_INTERNAL_SECRET`            | `src/app/evaluation.app.ts:469`           |
| secret | `azureContentSafety`             | `AZURE_CONTENT_SAFETY_KEY`                 | `src/app/evaluation.app.ts:470`           |
| config | `langevalsEndpoint`              | `LANGEVALS_ENDPOINT`                       | `../contract/src/evaluation.config.ts:44` |
| config | `nlpServiceUrl`                  | `LANGWATCH_NLP_SERVICE`                    | `../contract/src/evaluation.config.ts:45` |
| config | `stagingThresholdBytes`          | `LANGEVALS_STAGING_THRESHOLD_BYTES`        | `../contract/src/evaluation.config.ts:46` |
| config | `stagingTtlSeconds`              | `LANGEVALS_STAGING_TTL_SECONDS`            | `../contract/src/evaluation.config.ts:47` |
| config | `evaluationMaxPayloadBytes`      | `EVAL_MAX_PAYLOAD_BYTES`                   | `../contract/src/evaluation.config.ts:48` |
| config | `topicClusteringMaxPayloadBytes` | `TOPIC_CLUSTERING_MAX_PAYLOAD_BYTES`       | `../contract/src/evaluation.config.ts:49` |
| config | `inputsInlineMaxBytes`           | `LANGWATCH_EVAL_INPUTS_INLINE_MAX_BYTES`   | `../contract/src/evaluation.config.ts:53` |
| config | `inputsHardCeilingBytes`         | `LANGWATCH_EVAL_INPUTS_HARD_CEILING_BYTES` | `../contract/src/evaluation.config.ts:57` |
| config | `azureContentSafetyEndpoint`     | `AZURE_CONTENT_SAFETY_ENDPOINT`            | `../contract/src/evaluation.config.ts:61` |
| config | `enablePresidio`                 | `LANGWATCH_ENABLE_PRESIDIO`                | `../contract/src/evaluation.config.ts:62` |
| config | `enableLingua`                   | `LANGWATCH_ENABLE_LINGUA`                  | `../contract/src/evaluation.config.ts:63` |
| config | `evaluatorRetryWindowMinutes`    | `LANGWATCH_EVALUATOR_RETRY_WINDOW_MINUTES` | `../contract/src/evaluation.config.ts:67` |
| config | `foldCacheTtlSeconds`            | `LANGWATCH_FOLD_CACHE_TTL_SECONDS`         | `../contract/src/evaluation.config.ts:71` |

<!-- readme:generated:end -->
