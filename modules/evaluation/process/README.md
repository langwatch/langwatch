# @langwatch/evaluation-process

The server half of [evaluation](../README.md). Evaluations: running evaluators against traces, the evaluation runs that record their results, and the evaluator lists peers read.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("evaluation").withRepositories(evaluationRepositories).withChannels(evaluationChannels).withApi(EvaluationModule).withTransports(evaluationTrpcTransport, evaluationReviewTrpcTransport, evaluationsLegacyRest, onlineEvaluationEstimateRest, onlineEvaluationResultsRest, onlineEvaluationTestRest, evaluatorTestRest).provideMiddlewareContext(…).withEventing(evaluationProcessingEventing).withEventing(evaluationLifecycleEventing).withEventing(evaluationMicrobatchEventing).withEventing(evaluationBatchEventing).withEventing(evaluationProviderSpendEventing).withEventing(evaluationCorrectionEventing).withMigrations(…).withTasks(…).withIdIndexes(EVALUATION_ID_INDEXES, …).withIdIndexes(EVALUATION_SECOND_ID_INDEXES, …)`, `src/evaluation.module.ts:38`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`EvaluationApi`)

The complete callable Evaluation capability shared by process peers.

Peers call these through the token, declared at `../contract/src/evaluation.api.ts:162`; nothing else in this package is public.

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

#### `testEvaluator`

Runs an unsaved evaluator on the rows given, as the member; reports nothing.

```typescript
testEvaluator(options: { input: EvaluatorTestInput; by: Readonly<{ id: string }>; }): Promise<EvaluatorTestResult>;
```

#### `backtestOnlineEvaluationOnTraces`

Runs an unsaved online evaluation on the latest past traces its query matched, as the member, each verdict set beside the saved evaluation's stored one; reports nothing.

```typescript
backtestOnlineEvaluationOnTraces(options: { input: OnlineEvaluationTraceBacktestInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationTraceBacktestResult>;
```

#### `previewOnlineEvaluationTest`

The traces a test of the draft's query would run on, as the member; no judge runs.

```typescript
previewOnlineEvaluationTest(options: { input: OnlineEvaluationTestPreviewInput; by: Readonly<{ id: string }>; }): Promise<OnlineEvaluationTestPreview>;
```

#### `previewOnlineEvaluationForKey`

The traces a saved evaluation or a query picks, as the API key; no judge runs.

```typescript
previewOnlineEvaluationForKey(request: OnlineEvaluationKeyRequest<OnlineEvaluationRestPreviewInput>): Promise<OnlineEvaluationRestPreview>;
```

#### `previewKeyTestSpending`

What a paid run over a key would start, for the yes Langy asks first, or that it costs nothing. Refuses what the run itself would refuse, and judges nothing.

```typescript
previewKeyTestSpending(request: OnlineEvaluationTestSpendingRequest): Promise<OnlineEvaluationTestStart>;
```

#### `testOnlineEvaluationForKey`

Test it as an API key: the page's run under a spending limit, with what it cost. Refused without a limit when the evaluator can cost money, and while a budget blocks.

```typescript
testOnlineEvaluationForKey(request: OnlineEvaluationKeyRequest<OnlineEvaluationRestTestInput>): Promise<OnlineEvaluationRestTestResult>;
```

#### `backtestOnlineEvaluationForKey`

The same on past traces, beside the verdicts the saved evaluation stored for them.

```typescript
backtestOnlineEvaluationForKey(request: OnlineEvaluationKeyRequest<OnlineEvaluationRestBacktestInput>): Promise<OnlineEvaluationRestBacktestResult>;
```

#### `backtestOnlineEvaluationOnDatasetForKey`

The same on a dataset's first rows, beside the expected answers.

```typescript
backtestOnlineEvaluationOnDatasetForKey(request: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetBacktestInput>): Promise<OnlineEvaluationRestDatasetBacktestResult>;
```

#### `testEvaluatorForKey`

An evaluator, saved or not, judging rows the caller typed: the same limit and answer.

```typescript
testEvaluatorForKey(request: OnlineEvaluationKeyRequest<EvaluatorRestTestInput>): Promise<EvaluatorRestTestResult>;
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
estimateOnlineEvaluationCost(input: OnlineEvaluationEstimateInput, by: OnlineEvaluationReader): Promise<OnlineEvaluationEstimate>;
```

#### `findCachedOnlineEvaluationCosts`

What {@link estimateOnlineEvaluationCost} answered this person or key for exactly this draft in the last 5 minutes, empty when it did not (ADR-243). Reads the cache and counts nothing.

```typescript
findCachedOnlineEvaluationCosts(input: OnlineEvaluationEstimateInput, by: Readonly<{ askerId: string }>): Promise<{ costPerDayUsd: number; isAtLeast: boolean }[]>;
```

#### `listOnlineEvaluationSummaries`

Runs, result and cost a day of every online evaluation over the last seven days (ADR-245).

```typescript
listOnlineEvaluationSummaries(input: OnlineEvaluationSummariesInput, by: OnlineEvaluationReader): Promise<OnlineEvaluationSummaries>;
```

#### `getOnlineEvaluationResults`

One online evaluation's results over a window, split by evaluator version (ADR-245).

```typescript
getOnlineEvaluationResults(input: OnlineEvaluationResultsInput, by: OnlineEvaluationReader): Promise<OnlineEvaluationResults>;
```

#### `listOnlineEvaluationLatestResults`

One online evaluation's newest results in a window, newest first (ADR-245).

```typescript
listOnlineEvaluationLatestResults(input: OnlineEvaluationLatestResultsInput, by: OnlineEvaluationReader): Promise<OnlineEvaluationLatestResults>;
```

#### `listOnlineEvaluationBatches`

A batch-level online evaluation's windows, newest first, with N of M judged (ADR-261).

```typescript
listOnlineEvaluationBatches(input: OnlineEvaluationBatchesInput, by: OnlineEvaluationReader): Promise<OnlineEvaluationBatches>;
```

#### `getOnlineEvaluationBackfill`

The evaluation's newest backfill, its amounts only for a member who sees costs (ADR-277).

```typescript
getOnlineEvaluationBackfill(input: OnlineEvaluationBackfillStateInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationBackfillState>;
```

#### `previewOnlineEvaluationBackfill`

What a backfill from a date would judge and cost; it judges nothing.

```typescript
previewOnlineEvaluationBackfill(input: OnlineEvaluationBackfillPreviewInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationBackfillPreview>;
```

#### `startOnlineEvaluationBackfill`

```typescript
startOnlineEvaluationBackfill(input: OnlineEvaluationBackfillStartInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationBackfill>;
```

#### `stopOnlineEvaluationBackfill`

```typescript
stopOnlineEvaluationBackfill(input: OnlineEvaluationBackfillStopInput, by: Readonly<{ id: string }>): Promise<OnlineEvaluationBackfill>;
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

#### `findLastEvaluations`

Each project's newest run scheduled in `[since, until)`; one that ran none is left out.

```typescript
findLastEvaluations(input: EvaluatorOutcomeCountQuery): Promise<ProjectLastEvaluation[]>;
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

#### `listStoredErrorLeftovers`

Projects whose stored error texts still hold a key, with counts and why each row is kept.

```typescript
listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage>;
```

#### `countUsage`

The usage report's figures: online runs scheduled from `since`, failed and skipped apart.

```typescript
countUsage(input: { projectIds: readonly string[]; since: number; }): Promise<EvaluationUsageCount>;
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

#### `guardrailCallsFailClosed`

Whether the project's REST and SDK guardrails pass only what their evaluator judged (ADR-282, `release_online_evaluations_editor`). Two exceptions: a disabled monitor passes, and the Python SDK passes a call that got no answer, except for PII detection.

```typescript
guardrailCallsFailClosed(input: Readonly<{ projectId: string }>): Promise<boolean>;
```

#### `readGuardrailConversation`

The stored conversation a guardrail call names by `thread_id`, as its key may read it.

```typescript
readGuardrailConversation(input: GuardrailConversationInput): Promise<GuardrailConversationReading>;
```

#### `answerPlainJsonCall`

A plain JSON call's answer within 95 s, else `EvaluationResponseTimeoutError`; marking the judge adds at most 1 s, inside the edge's 100 s cut. Best effort: a plain JSON resend while it runs, or within 2 minutes of a verdict it reached, gets that verdict instead of a second judge.

```typescript
answerPlainJsonCall(input: PlainJsonEvaluateCall<A>): Promise<A>;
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

#### `isPiiGuardrailSwitchedOff`

Whether a saved PII evaluator has guardrails and every one of them is switched off.

```typescript
isPiiGuardrailSwitchedOff(input: EvaluationGuardrailsLookup): Promise<boolean>;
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

## REST transport

### `evaluationsLegacyRest`

|             |                                                |
| ----------- | ---------------------------------------------- |
| Declared at | `src/transport/evaluations-legacy.rest.ts:251` |
| Base URL    | none: each route's path is its address         |
| Addressing  | literal                                        |
| Credential  | project                                        |

#### `GET /api/evaluations/list` · `getApiEvaluationsList`

List the built-in evaluators

Public: static evaluator catalogue; the same list for every caller, no project data. Declared at `src/transport/evaluations-legacy.rest.ts:259`.

Answers at `/api/evaluations/list`, `/api/v1/evaluations/list`.

```typescript
// Response: inline, src/transport/evaluations-legacy.rest.ts:266
type Response = unknown;
```

#### `POST /api/evaluations/:evaluator/evaluate` · `postApiEvaluationsByEvaluatorEvaluate`

Run an evaluator

Permission `evaluations:create`, and `traces:view` when `thread_id` is sent. Declared at `src/transport/evaluations-legacy.rest.ts:287`.

Answers at `/api/evaluations/:evaluator/evaluate`, `/api/v1/evaluations/:evaluator/evaluate`.

```typescript
// Params: evaluatorParamsSchema, ../contract/src/evaluation-legacy.schemas.ts:19
interface Params {
  evaluator: string;
}
// Body: evaluateBodySchema, ../contract/src/evaluation-guardrail-call.ts:10
interface Body {
  thread_id?: unknown;
  [key: string]: unknown;
}
// Response: inline, src/transport/evaluations-legacy.rest.ts:304
type Response = unknown;
```

#### `POST /api/evaluations/:evaluator/:subpath/evaluate` · `postApiEvaluationsByEvaluatorBySubpathEvaluate`

Run a namespaced evaluator

Permission `evaluations:create`, and `traces:view` when `thread_id` is sent. Declared at `src/transport/evaluations-legacy.rest.ts:351`.

Answers at `/api/evaluations/:evaluator/:subpath/evaluate`, `/api/v1/evaluations/:evaluator/:subpath/evaluate`.

```typescript
// Params: namespacedEvaluatorParamsSchema, ../contract/src/evaluation-legacy.schemas.ts:29
interface Params {
  evaluator: string;
  subpath: string;
}
type Body = z.infer<typeof evaluateBodySchema>; // ../contract/src/evaluation-guardrail-call.ts:10
// Response: inline, src/transport/evaluations-legacy.rest.ts:371
type Response = unknown;
```

#### `POST /api/guardrails/:evaluator/evaluate` · `postApiGuardrailsByEvaluatorEvaluate`

Run an evaluator as a guardrail

Permission `evaluations:create`, and `traces:view` when `thread_id` is sent. Declared at `src/transport/evaluations-legacy.rest.ts:418`.

Answers at `/api/guardrails/:evaluator/evaluate`, `/api/v1/guardrails/:evaluator/evaluate`.

```typescript
type Params = z.infer<typeof evaluatorParamsSchema>; // ../contract/src/evaluation-legacy.schemas.ts:19
type Body = z.infer<typeof evaluateBodySchema>; // ../contract/src/evaluation-guardrail-call.ts:10
// Response: inline, src/transport/evaluations-legacy.rest.ts:432
type Response = unknown;
```

#### `POST /api/guardrails/:evaluator/:subpath/evaluate` · `postApiGuardrailsByEvaluatorBySubpathEvaluate`

Run a saved or namespaced evaluator as a guardrail

Permission `evaluations:create`, and `traces:view` when `thread_id` is sent. Declared at `src/transport/evaluations-legacy.rest.ts:476`.

Answers at `/api/guardrails/:evaluator/:subpath/evaluate`, `/api/v1/guardrails/:evaluator/:subpath/evaluate`.

```typescript
type Params = z.infer<typeof namespacedEvaluatorParamsSchema>; // ../contract/src/evaluation-legacy.schemas.ts:29
type Body = z.infer<typeof evaluateBodySchema>; // ../contract/src/evaluation-guardrail-call.ts:10
// Response: inline, src/transport/evaluations-legacy.rest.ts:493
type Response = unknown;
```

### `evaluatorTestRest`

|             |                                              |
| ----------- | -------------------------------------------- |
| Declared at | `src/transport/evaluator-test.rest.ts:21`    |
| Base URL    | `/api/evaluators`, twin `/api/v1/evaluators` |
| Addressing  | dated                                        |
| Credential  | project                                      |
| Versions    | `2026-08-07`                                 |

#### `POST /test` · `postApiEvaluatorsTest`

Test an evaluator on rows you send

Permission `evaluations:manage and traces:view and cost:view`. Declared at `src/transport/evaluator-test.rest.ts:26`.

Answers at `/api/evaluators/test`, `/api/v1/evaluators/test`; also, undocumented, `/api/evaluators/2026-08-07/test`, `/api/v1/evaluators/2026-08-07/test`, `/api/evaluators/latest/test`, `/api/v1/evaluators/latest/test`.

```typescript
type Body = z.infer<typeof evaluatorRestTestInputSchema>; // ../contract/src/evaluator-test-rest.ts:67
type Response = z.infer<typeof evaluatorRestTestResultSchema>; // ../contract/src/evaluator-test-rest.ts:84
```

### `onlineEvaluationEstimateRest`

|             |                                                       |
| ----------- | ----------------------------------------------------- |
| Declared at | `src/transport/online-evaluation-estimate.rest.ts:34` |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors`              |
| Addressing  | dated                                                 |
| Credential  | project                                               |
| Versions    | `2026-08-07`                                          |

#### `POST /estimate` · `postApiMonitorsEstimate`

Count what a query matches

Permission `evaluations:view and traces:view`. Declared at `src/transport/online-evaluation-estimate.rest.ts:39`.

Answers at `/api/monitors/estimate`, `/api/v1/monitors/estimate`; also, undocumented, `/api/monitors/2026-08-07/estimate`, `/api/v1/monitors/2026-08-07/estimate`, `/api/monitors/latest/estimate`, `/api/v1/monitors/latest/estimate`.

```typescript
type Body = z.infer<typeof estimateBodySchema>; // src/transport/online-evaluation-estimate.rest.ts:25
type Response = z.infer<typeof onlineEvaluationEstimateSchema>; // ../contract/src/evaluation-trpc.schemas.ts:745
```

### `onlineEvaluationResultsRest`

|             |                                                      |
| ----------- | ---------------------------------------------------- |
| Declared at | `src/transport/online-evaluation-results.rest.ts:36` |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors`             |
| Addressing  | dated                                                |
| Credential  | project                                              |
| Versions    | `2026-08-07`                                         |

#### `GET /results/summary` · `getApiMonitorsResultsSummary`

Read every online evaluation's week

Permission `evaluations:view`. Declared at `src/transport/online-evaluation-results.rest.ts:41`.

Answers at `/api/monitors/results/summary`, `/api/v1/monitors/results/summary`; also, undocumented, `/api/monitors/2026-08-07/results/summary`, `/api/v1/monitors/2026-08-07/results/summary`, `/api/monitors/latest/results/summary`, `/api/v1/monitors/latest/results/summary`.

```typescript
// Query: onlineEvaluationRestSummariesQuerySchema, ../contract/src/online-evaluation-results-rest.ts:40
interface Query {
  timeZone?: string;
}
type Response = z.infer<typeof onlineEvaluationSummariesSchema>; // ../contract/src/evaluation.performance.ts:200
```

#### `GET /:monitorId/results` · `getApiMonitorsByMonitorIdResults`

Read an online evaluation's results

Permission `evaluations:view`. Declared at `src/transport/online-evaluation-results.rest.ts:63`.

Answers at `/api/monitors/:monitorId/results`, `/api/v1/monitors/:monitorId/results`; also, undocumented, `/api/monitors/2026-08-07/:monitorId/results`, `/api/v1/monitors/2026-08-07/:monitorId/results`, `/api/monitors/latest/:monitorId/results`, `/api/v1/monitors/latest/:monitorId/results`.

```typescript
// Params: onlineEvaluationRestParamsSchema, ../contract/src/online-evaluation-results-rest.ts:26
interface Params {
  monitorId: string;
}
// Query: onlineEvaluationRestResultsQuerySchema, ../contract/src/online-evaluation-results-rest.ts:103
interface Query {
  days?: number;
  start?: number;
  end?: number;
  timeZone?: string;
}
type Response = z.infer<typeof onlineEvaluationResultsSchema>; // ../contract/src/evaluation.performance.ts:287
```

#### `GET /:monitorId/results/latest` · `getApiMonitorsByMonitorIdResultsLatest`

List an online evaluation's latest results

Permission `evaluations:view`. Declared at `src/transport/online-evaluation-results.rest.ts:90`.

Answers at `/api/monitors/:monitorId/results/latest`, `/api/v1/monitors/:monitorId/results/latest`; also, undocumented, `/api/monitors/2026-08-07/:monitorId/results/latest`, `/api/v1/monitors/2026-08-07/:monitorId/results/latest`, `/api/monitors/latest/:monitorId/results/latest`, `/api/v1/monitors/latest/:monitorId/results/latest`.

```typescript
type Params = z.infer<typeof onlineEvaluationRestParamsSchema>; // ../contract/src/online-evaluation-results-rest.ts:26
// Query: onlineEvaluationRestLatestQuerySchema, ../contract/src/online-evaluation-results-rest.ts:125
interface Query {
  days?: number;
  start?: number;
  end?: number;
  limit?: number;
  failed?: "true" | "false";
}
type Response = z.infer<typeof onlineEvaluationLatestResultsSchema>; // ../contract/src/evaluation.performance.ts:361
```

#### `GET /:monitorId/batches` · `getApiMonitorsByMonitorIdBatches`

List a batch evaluation's batches

Permission `evaluations:view`. Declared at `src/transport/online-evaluation-results.rest.ts:123`.

Answers at `/api/monitors/:monitorId/batches`, `/api/v1/monitors/:monitorId/batches`; also, undocumented, `/api/monitors/2026-08-07/:monitorId/batches`, `/api/v1/monitors/2026-08-07/:monitorId/batches`, `/api/monitors/latest/:monitorId/batches`, `/api/v1/monitors/latest/:monitorId/batches`.

```typescript
type Params = z.infer<typeof onlineEvaluationRestParamsSchema>; // ../contract/src/online-evaluation-results-rest.ts:26
// Query: onlineEvaluationRestBatchesQuerySchema, ../contract/src/online-evaluation-results-rest.ts:140
interface Query {
  limit?: number;
}
type Response = z.infer<typeof onlineEvaluationBatchesSchema>; // ../contract/src/evaluation.performance.ts:425
```

#### `GET /:monitorId/topics` · `getApiMonitorsByMonitorIdTopics`

Read a topic evaluation's topics

Permission `evaluations:view`. Declared at `src/transport/online-evaluation-results.rest.ts:147`.

Answers at `/api/monitors/:monitorId/topics`, `/api/v1/monitors/:monitorId/topics`; also, undocumented, `/api/monitors/2026-08-07/:monitorId/topics`, `/api/v1/monitors/2026-08-07/:monitorId/topics`, `/api/monitors/latest/:monitorId/topics`, `/api/v1/monitors/latest/:monitorId/topics`.

```typescript
type Params = z.infer<typeof onlineEvaluationRestParamsSchema>; // ../contract/src/online-evaluation-results-rest.ts:26
// Query: onlineEvaluationRestTopicsQuerySchema, ../contract/src/online-evaluation-results-rest.ts:158
interface Query {
  days?: number;
  start?: number;
  end?: number;
  outcomeMonitorId?: string;
}
type Response = z.infer<typeof onlineEvaluationTopicsSchema>; // ../contract/src/evaluation.performance.ts:516
```

### `onlineEvaluationTestRest`

|             |                                                   |
| ----------- | ------------------------------------------------- |
| Declared at | `src/transport/online-evaluation-test.rest.ts:78` |
| Base URL    | `/api/monitors`, twin `/api/v1/monitors`          |
| Addressing  | dated                                             |
| Credential  | project                                           |
| Versions    | `2026-08-07`                                      |

#### `POST /preview-traces` · `postApiMonitorsPreview`

Preview the traces an online evaluation picks

Permission `evaluations:manage and traces:view`. Declared at `src/transport/online-evaluation-test.rest.ts:83`.

Answers at `/api/monitors/preview-traces`, `/api/v1/monitors/preview-traces`; also, undocumented, `/api/monitors/2026-08-07/preview-traces`, `/api/v1/monitors/2026-08-07/preview-traces`, `/api/monitors/latest/preview-traces`, `/api/v1/monitors/latest/preview-traces`.

```typescript
type Body = z.infer<typeof onlineEvaluationRestPreviewInputSchema>; // ../contract/src/online-evaluation-test-rest.ts:123
type Response = z.infer<typeof onlineEvaluationRestPreviewSchema>; // ../contract/src/online-evaluation-test-rest.ts:266
```

#### `POST /test` · `postApiMonitorsTest`

Test an online evaluation on recent traces

Permission `evaluations:manage and traces:view and cost:view`. Declared at `src/transport/online-evaluation-test.rest.ts:111`.

Answers at `/api/monitors/test`, `/api/v1/monitors/test`; also, undocumented, `/api/monitors/2026-08-07/test`, `/api/v1/monitors/2026-08-07/test`, `/api/monitors/latest/test`, `/api/v1/monitors/latest/test`.

```typescript
type Body = z.infer<typeof onlineEvaluationRestTestInputSchema>; // ../contract/src/online-evaluation-test-rest.ts:152
type Response = z.infer<typeof onlineEvaluationRestTestResultSchema>; // ../contract/src/online-evaluation-test-rest.ts:277
```

#### `POST /backtest` · `postApiMonitorsBacktest`

Backtest an online evaluation on past traces

Permission `evaluations:manage and traces:view and cost:view`. Declared at `src/transport/online-evaluation-test.rest.ts:142`.

Answers at `/api/monitors/backtest`, `/api/v1/monitors/backtest`; also, undocumented, `/api/monitors/2026-08-07/backtest`, `/api/v1/monitors/2026-08-07/backtest`, `/api/monitors/latest/backtest`, `/api/v1/monitors/latest/backtest`.

```typescript
type Body = z.infer<typeof onlineEvaluationRestBacktestInputSchema>; // ../contract/src/online-evaluation-test-rest.ts:181
type Response = z.infer<typeof onlineEvaluationRestBacktestResultSchema>; // ../contract/src/online-evaluation-test-rest.ts:288
```

#### `POST /backtest/dataset` · `postApiMonitorsBacktestDataset`

Backtest an online evaluation on a dataset

Permission `evaluations:manage and datasets:view and cost:view`. Declared at `src/transport/online-evaluation-test.rest.ts:175`.

Answers at `/api/monitors/backtest/dataset`, `/api/v1/monitors/backtest/dataset`; also, undocumented, `/api/monitors/2026-08-07/backtest/dataset`, `/api/v1/monitors/2026-08-07/backtest/dataset`, `/api/monitors/latest/backtest/dataset`, `/api/v1/monitors/latest/backtest/dataset`.

```typescript
type Body = z.infer<typeof onlineEvaluationRestDatasetBacktestInputSchema>; // ../contract/src/online-evaluation-test-rest.ts:218
type Response = z.infer<typeof onlineEvaluationRestDatasetBacktestResultSchema>; // ../contract/src/online-evaluation-test-rest.ts:301
```

## tRPC transport

### `evaluationReviews`

Contract `../contract/src/evaluation-review.trpc.ts:33`, router `src/transport/evaluation-review.trpc.ts:59`.

| Procedure                          | Kind     | Gate                                                                 | Input                             | Output                       |
| ---------------------------------- | -------- | -------------------------------------------------------------------- | --------------------------------- | ---------------------------- |
| `evaluationReviews.getResult`      | query    | Permission `evaluations:view and traces:view and annotations:view`   | `reviewResultInputSchema`         | `reviewResultSchema`         |
| `evaluationReviews.correct`        | mutation | Permission `annotations:create and evaluations:view`                 | `correctResultInputSchema`        | `correctedResultSchema`      |
| `evaluationReviews.addExample`     | mutation | Permission `evaluations:update and traces:view and annotations:view` | `addReviewExampleInputSchema`     | `reviewExamplesHeldSchema`   |
| `evaluationReviews.removeExample`  | mutation | Permission `evaluations:update`                                      | `removeReviewExampleInputSchema`  | `reviewExamplesHeldSchema`   |
| `evaluationReviews.getCorrections` | query    | Permission `evaluations:update and traces:view and annotations:view` | `evaluatorCorrectionsInputSchema` | `evaluatorCorrectionsSchema` |
| `evaluationReviews.getReviews`     | query    | Permission `evaluations:view`                                        | `evaluationReviewsInputSchema`    | `evaluationReviewsSchema`    |
| `evaluationReviews.startBatch`     | mutation | Permission `evaluations:update`                                      | `evaluationReviewsInputSchema`    | `startedReviewBatchSchema`   |
| `evaluationReviews.agree`          | mutation | Permission `annotations:create and evaluations:view`                 | `agreeWithResultInputSchema`      | `reviewCountsSchema`         |
| `evaluationReviews.finishBatch`    | mutation | Permission `evaluations:update`                                      | `reviewBatchInputSchema`          | `reviewCountsSchema`         |
| `evaluationReviews.getChecks`      | query    | Permission `evaluations:view`                                        | `evaluationReviewsInputSchema`    | `evaluationChecksSchema`     |
| `evaluationReviews.setRejudge`     | mutation | Permission `evaluations:update`                                      | `setRejudgeInputSchema`           | `evaluationChecksSchema`     |

```typescript
// evaluationReviews.getResult
// Input: reviewResultInputSchema, ../contract/src/evaluation-review.schemas.ts:59
interface Input {
  projectId: string;
  evaluationId: string;
}
type Output = z.infer<typeof reviewResultSchema>; // ../contract/src/evaluation-review.schemas.ts:109

// evaluationReviews.correct
// Input: correctResultInputSchema, ../contract/src/evaluation-review.schemas.ts:122
interface Input {
  projectId: string;
  evaluationId: string;
  correction: {
    passed?: boolean;
    label?: string;
    score?: number;
  };
  note?: string;
}
// Output: correctedResultSchema, ../contract/src/evaluation-review.schemas.ts:127
interface Output {
  annotationId: string;
}

// evaluationReviews.addExample
// Input: addReviewExampleInputSchema, ../contract/src/evaluation-review.schemas.ts:138
interface Input {
  projectId: string;
  annotationId: string;
}
// Output: reviewExamplesHeldSchema, ../contract/src/evaluation-review.schemas.ts:190
interface Output {
  count: number;
  max: number;
  version: number | null;
  heldOnLabel: string | null;
}

// evaluationReviews.removeExample
// Input: removeReviewExampleInputSchema, ../contract/src/evaluation-review.schemas.ts:150
interface Input {
  projectId: string;
  monitorId: string;
  annotationId: string;
}
type Output = z.infer<typeof reviewExamplesHeldSchema>; // ../contract/src/evaluation-review.schemas.ts:190

// evaluationReviews.getCorrections
// Input: evaluatorCorrectionsInputSchema, ../contract/src/evaluation-review.schemas.ts:161
interface Input {
  projectId: string;
  evaluatorId: string;
}
type Output = z.infer<typeof evaluatorCorrectionsSchema>; // ../contract/src/evaluation-review.schemas.ts:174

// evaluationReviews.getReviews
// Input: evaluationReviewsInputSchema, ../contract/src/evaluation-review.schemas.ts:201
interface Input {
  projectId: string;
  monitorId: string;
}
type Output = z.infer<typeof evaluationReviewsSchema>; // ../contract/src/evaluation-review.schemas.ts:290

// evaluationReviews.startBatch
type Input = z.infer<typeof evaluationReviewsInputSchema>; // ../contract/src/evaluation-review.schemas.ts:201
// Output: startedReviewBatchSchema, ../contract/src/evaluation-review.schemas.ts:365
interface Output {
  batchId: string;
  size: number;
}

// evaluationReviews.agree
// Input: agreeWithResultInputSchema, ../contract/src/evaluation-review.schemas.ts:314
interface Input {
  projectId: string;
  batchId: string;
  evaluationId: string;
  ownCorrectionId: string | null;
  otherCorrectionId: string | null;
}
// Output: reviewCountsSchema, ../contract/src/evaluation-review.schemas.ts:230
interface Output {
  size: number;
  reviewed: number;
  agreed: number;
  corrected: number;
  required: number;
}

// evaluationReviews.finishBatch
// Input: reviewBatchInputSchema, ../contract/src/evaluation-review.schemas.ts:298
interface Input {
  projectId: string;
  batchId: string;
}
type Output = z.infer<typeof reviewCountsSchema>; // ../contract/src/evaluation-review.schemas.ts:230

// evaluationReviews.getChecks
type Input = z.infer<typeof evaluationReviewsInputSchema>; // ../contract/src/evaluation-review.schemas.ts:201
type Output = z.infer<typeof evaluationChecksSchema>; // ../contract/src/evaluation-review.schemas.ts:348

// evaluationReviews.setRejudge
// Input: setRejudgeInputSchema, ../contract/src/evaluation-review.schemas.ts:357
interface Input {
  projectId: string;
  monitorId: string;
  isOn: boolean;
}
type Output = z.infer<typeof evaluationChecksSchema>; // ../contract/src/evaluation-review.schemas.ts:348
```

### `evaluations`

Contract `../contract/src/evaluation.trpc.ts:57`, router `src/transport/evaluation.trpc.ts:10`.

| Procedure                                       | Kind     | Gate                                                          | Input                                        | Output                                      |
| ----------------------------------------------- | -------- | ------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------- |
| `evaluations.availableEvaluators`               | query    | Permission `evaluations:view`                                 | `evaluationProjectScopeSchema`               | `evaluatorCatalogueSchema`                  |
| `evaluations.availableCustomEvaluators`         | query    | Permission `evaluations:view`                                 | `evaluationProjectScopeSchema`               | inline                                      |
| `evaluations.runEvaluation`                     | mutation | Permission `evaluations:create`                               | `runTraceEvaluationInputSchema`              | `evaluationRunOutcomeSchema`                |
| `evaluations.testOnlineEvaluation`              | mutation | Permission `evaluations:manage and traces:view`               | `onlineEvaluationTestInputSchema`            | `onlineEvaluationTestResultSchema`          |
| `evaluations.backtestOnlineEvaluation`          | mutation | Permission `evaluations:manage and datasets:view`             | `onlineEvaluationBacktestInputSchema`        | `onlineEvaluationBacktestResultSchema`      |
| `evaluations.testEvaluator`                     | mutation | Permission `evaluations:manage and traces:view`               | `evaluatorTestInputSchema`                   | `evaluatorTestResultSchema`                 |
| `evaluations.backtestOnlineEvaluationOnTraces`  | mutation | Permission `evaluations:manage and traces:view`               | `onlineEvaluationTraceBacktestInputSchema`   | `onlineEvaluationTraceBacktestResultSchema` |
| `evaluations.previewOnlineEvaluationTest`       | query    | Permission `evaluations:manage and traces:view`               | `onlineEvaluationTestPreviewInputSchema`     | `onlineEvaluationTestPreviewSchema`         |
| `evaluations.warmupLambda`                      | mutation | Permission `evaluations:view`                                 | `warmupEvaluatorsInputSchema`                | `evaluationWarmupSchema`                    |
| `evaluations.getMonitorPerformanceForProject`   | query    | Permission `evaluations:view and analytics:view`              | `monitorPerformanceForProjectInputSchema`    | inline                                      |
| `evaluations.getEvaluationInputs`               | query    | Permission `traces:view`                                      | `evaluationInputsInputSchema`                | `evaluationInputsSchema`                    |
| `evaluations.estimateOnlineEvaluationCost`      | query    | Permission `evaluations:view and traces:view`                 | `onlineEvaluationEstimateInputSchema`        | `onlineEvaluationEstimateSchema`            |
| `evaluations.listOnlineEvaluationSummaries`     | query    | Permission `evaluations:view`                                 | `onlineEvaluationSummariesInputSchema`       | `onlineEvaluationSummariesSchema`           |
| `evaluations.getOnlineEvaluationResults`        | query    | Permission `evaluations:view`                                 | `onlineEvaluationResultsInputSchema`         | `onlineEvaluationResultsSchema`             |
| `evaluations.listOnlineEvaluationLatestResults` | query    | Permission `evaluations:view`                                 | `onlineEvaluationLatestResultsInputSchema`   | `onlineEvaluationLatestResultsSchema`       |
| `evaluations.listOnlineEvaluationBatches`       | query    | Permission `evaluations:view`                                 | `onlineEvaluationBatchesInputSchema`         | `onlineEvaluationBatchesSchema`             |
| `evaluations.getOnlineEvaluationBackfill`       | query    | Permission `evaluations:view`                                 | `onlineEvaluationBackfillStateInputSchema`   | `onlineEvaluationBackfillStateSchema`       |
| `evaluations.previewOnlineEvaluationBackfill`   | query    | Permission `evaluations:manage and traces:view and cost:view` | `onlineEvaluationBackfillPreviewInputSchema` | `onlineEvaluationBackfillPreviewSchema`     |
| `evaluations.startOnlineEvaluationBackfill`     | mutation | Permission `evaluations:manage and traces:view and cost:view` | `onlineEvaluationBackfillStartInputSchema`   | `onlineEvaluationBackfillSchema`            |
| `evaluations.stopOnlineEvaluationBackfill`      | mutation | Permission `evaluations:manage`                               | `onlineEvaluationBackfillStopInputSchema`    | `onlineEvaluationBackfillSchema`            |
| `evaluations.listOnlineEvaluationTopics`        | query    | Permission `evaluations:view`                                 | `onlineEvaluationTopicsInputSchema`          | `onlineEvaluationTopicsSchema`              |

```typescript
// evaluations.availableEvaluators
// Input: evaluationProjectScopeSchema, ../contract/src/evaluation-trpc.schemas.ts:33
interface Input {
  projectId: string;
}
type Output = z.infer<typeof evaluatorCatalogueSchema>; // ../contract/src/evaluation.responses.ts:59

// evaluations.availableCustomEvaluators
type Input = z.infer<typeof evaluationProjectScopeSchema>; // ../contract/src/evaluation-trpc.schemas.ts:33
// Output: inline, ../contract/src/evaluation.trpc.ts:70
type Output = {
  id: string;
  name: string;
  versions: Record<string, unknown>[];
  [key: string]: unknown;
}[];

// evaluations.runEvaluation
type Input = z.infer<typeof runTraceEvaluationInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:103
type Output = z.infer<typeof evaluationRunOutcomeSchema>; // ../contract/src/evaluation.responses.ts:76

// evaluations.testOnlineEvaluation
type Input = z.infer<typeof onlineEvaluationTestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:241
type Output = z.infer<typeof onlineEvaluationTestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:333

// evaluations.backtestOnlineEvaluation
type Input = z.infer<typeof onlineEvaluationBacktestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:359
type Output = z.infer<typeof onlineEvaluationBacktestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:397

// evaluations.testEvaluator
type Input = z.infer<typeof evaluatorTestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:435
type Output = z.infer<typeof evaluatorTestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:445

// evaluations.backtestOnlineEvaluationOnTraces
type Input = z.infer<typeof onlineEvaluationTraceBacktestInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:470
type Output = z.infer<typeof onlineEvaluationTraceBacktestResultSchema>; // ../contract/src/evaluation-trpc.schemas.ts:515

// evaluations.previewOnlineEvaluationTest
type Input = z.infer<typeof onlineEvaluationTestPreviewInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:270
type Output = z.infer<typeof onlineEvaluationTestPreviewSchema>; // ../contract/src/evaluation-trpc.schemas.ts:300

// evaluations.warmupLambda
// Input: warmupEvaluatorsInputSchema, ../contract/src/evaluation-trpc.schemas.ts:114
interface Input {
  projectId: string;
  count?: number;
}
// Output: evaluationWarmupSchema, ../contract/src/evaluation.responses.ts:82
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
// Output: onlineEvaluationPerformanceSchema.array() (inline, ../contract/src/evaluation.trpc.ts:135)

// evaluations.getEvaluationInputs
// Input: evaluationInputsInputSchema, ../contract/src/evaluation-trpc.schemas.ts:47
interface Input {
  projectId: string;
  evaluationId: string;
  tenantId?: string;
}
// Output: evaluationInputsSchema, ../contract/src/evaluation-trpc.schemas.ts:57
type Output =
  | {
      previewOnly: true;
      preview: string;
      truncated: boolean;
    }
  | Record<string, unknown>
  | null;

// evaluations.estimateOnlineEvaluationCost
type Input = z.infer<typeof onlineEvaluationEstimateInputSchema>; // ../contract/src/evaluation-trpc.schemas.ts:682
type Output = z.infer<typeof onlineEvaluationEstimateSchema>; // ../contract/src/evaluation-trpc.schemas.ts:745

// evaluations.listOnlineEvaluationSummaries
// Input: onlineEvaluationSummariesInputSchema, ../contract/src/evaluation.performance.ts:187
interface Input {
  projectId: string;
  timeZone?: string;
}
type Output = z.infer<typeof onlineEvaluationSummariesSchema>; // ../contract/src/evaluation.performance.ts:200

// evaluations.getOnlineEvaluationResults
// Input: onlineEvaluationResultsInputSchema, ../contract/src/evaluation.performance.ts:229
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  timeZone?: string;
}
type Output = z.infer<typeof onlineEvaluationResultsSchema>; // ../contract/src/evaluation.performance.ts:287

// evaluations.listOnlineEvaluationLatestResults
// Input: onlineEvaluationLatestResultsInputSchema, ../contract/src/evaluation.performance.ts:320
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  limit?: number;
  failedOnly?: boolean;
}
type Output = z.infer<typeof onlineEvaluationLatestResultsSchema>; // ../contract/src/evaluation.performance.ts:361

// evaluations.listOnlineEvaluationBatches
// Input: onlineEvaluationBatchesInputSchema, ../contract/src/evaluation.performance.ts:374
interface Input {
  projectId: string;
  monitorId: string;
  limit?: number;
}
type Output = z.infer<typeof onlineEvaluationBatchesSchema>; // ../contract/src/evaluation.performance.ts:425

// evaluations.getOnlineEvaluationBackfill
// Input: onlineEvaluationBackfillStateInputSchema, ../contract/src/online-evaluation-backfill.ts:142
interface Input {
  projectId: string;
  monitorId: string;
}
type Output = z.infer<typeof onlineEvaluationBackfillStateSchema>; // ../contract/src/online-evaluation-backfill.ts:186

// evaluations.previewOnlineEvaluationBackfill
// Input: onlineEvaluationBackfillPreviewInputSchema, ../contract/src/online-evaluation-backfill.ts:56
interface Input {
  projectId: string;
  monitorId: string;
  from: number;
}
type Output = z.infer<typeof onlineEvaluationBackfillPreviewSchema>; // ../contract/src/online-evaluation-backfill.ts:97

// evaluations.startOnlineEvaluationBackfill
// Input: onlineEvaluationBackfillStartInputSchema, ../contract/src/online-evaluation-backfill.ts:115
interface Input {
  projectId: string;
  monitorId: string;
  from: number;
  expected: number;
  revision: string;
  limitUsd: number | null;
}
type Output = z.infer<typeof onlineEvaluationBackfillSchema>; // ../contract/src/online-evaluation-backfill.ts:173

// evaluations.stopOnlineEvaluationBackfill
// Input: onlineEvaluationBackfillStopInputSchema, ../contract/src/online-evaluation-backfill.ts:129
interface Input {
  projectId: string;
  monitorId: string;
  backfillId: string;
}
type Output = z.infer<typeof onlineEvaluationBackfillSchema>; // ../contract/src/online-evaluation-backfill.ts:173

// evaluations.listOnlineEvaluationTopics
// Input: onlineEvaluationTopicsInputSchema, ../contract/src/evaluation.performance.ts:458
interface Input {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  outcomeMonitorId?: string;
}
type Output = z.infer<typeof onlineEvaluationTopicsSchema>; // ../contract/src/evaluation.performance.ts:516
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `evaluation_batch` (aggregate `global`)

Declared at `src/eventing/evaluation-batch.pipeline.ts:87`.

| Kind            | Name                         | Handles                                                                                | Declared at                                     |
| --------------- | ---------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------- |
| command         | –                            | –                                                                                      | `src/eventing/evaluation-batch.pipeline.ts:93`  |
| command         | –                            | –                                                                                      | `src/eventing/evaluation-batch.pipeline.ts:106` |
| command         | –                            | –                                                                                      | `src/eventing/evaluation-batch.pipeline.ts:121` |
| process manager | `onlineEvaluationBatch`      | every 1 min (`BATCH_CLOCK_EVERY_MS = BATCH_TICK_MS`); intents `prune`, `tick` (outbox) | `src/eventing/evaluation-batch.pipeline.ts:138` |
| process manager | `onlineEvaluationBackfill`   | every 1 min (`BATCH_TICK_MS`); intents `tick` (outbox)                                 | `src/eventing/evaluation-batch.pipeline.ts:153` |
| process manager | `onlineEvaluationDailyCheck` | every 1 h (`DAILY_CHECK_TICK_MS = HOUR_MS`); intents `tick` (outbox)                   | `src/eventing/evaluation-batch.pipeline.ts:162` |
| process manager | `evaluationStuckRunSweep`    | every 15 min (`STUCK_RUN_SWEEP_EVERY_MS = 15 * 60 * 1000`); intents `sweep` (outbox)   | `src/eventing/evaluation-batch.pipeline.ts:171` |

### Pipeline `evaluation_correction` (aggregate `global`)

Declared at `src/eventing/evaluation-correction.pipeline.ts:50`.

| Kind            | Name                          | Handles                                                               | Declared at                                         |
| --------------- | ----------------------------- | --------------------------------------------------------------------- | --------------------------------------------------- |
| peer subscriber | `evaluationCorrectionUpdated` | `lw.annotation.updated` from [annotation](../../annotation/README.md) | `src/eventing/evaluation-correction.pipeline.ts:56` |
| peer subscriber | `evaluationCorrectionDeleted` | `lw.annotation.deleted` from [annotation](../../annotation/README.md) | `src/eventing/evaluation-correction.pipeline.ts:62` |

### Pipeline `evaluation_lifecycle` (aggregate `evaluation_lifecycle`)

Declared at `src/eventing/evaluation-lifecycle.pipeline.ts:87`. Events: `evaluationRanEventSchema`, `evaluationLifecycleCompletedEventSchema`, `evaluationMonitorErrorRateExceededEventSchema`, `evaluationMonitorQueryRefusedEventSchema`, `evaluationOnlineEvaluationCappedEventSchema`, `evaluationOnlineEvaluationResumedEventSchema`, `evaluationTraceRowsErasedEventSchema`, `evaluationTraceRowsEraseFailedEventSchema`, `evaluationBatchWindowSettledEventSchema`.

| Kind            | Name                                 | Handles                                                              | Declared at                                         |
| --------------- | ------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------- |
| command         | `recordEvaluationRan`                | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:102` |
| command         | `recordEvaluationLifecycleCompleted` | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:103` |
| command         | `recordMonitorErrorRateExceeded`     | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:104` |
| command         | `recordMonitorQueryRefused`          | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:105` |
| command         | `recordOnlineEvaluationCapped`       | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:106` |
| command         | `recordOnlineEvaluationResumed`      | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:107` |
| command         | `recordTraceRowsErased`              | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:108` |
| command         | `recordTraceRowsEraseFailed`         | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:109` |
| command         | `recordBatchWindowSettled`           | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:110` |
| peer subscriber | `eraseTraceRows`                     | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/evaluation-lifecycle.pipeline.ts:113` |
| retention       | `≈ retention`                        | –                                                                    | `src/eventing/evaluation-lifecycle.pipeline.ts:125` |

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
| command                    | –                                                                                              | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:256` |
| command                    | `completeEvaluation`                                                                           | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:265` |
| command                    | –                                                                                              | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:268` |
| subscriber                 | `lifecycleCompletedDrain`                                                                      | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:233` |
| peer subscriber            | `traceEvaluationTrigger`                                                                       | `lw.obs.trace.span_received` from [trace](../../trace/README.md)             | `src/eventing/evaluation-processing-definition.pipeline.ts:282` |
| peer subscriber            | `traceOriginEvaluationTrigger`                                                                 | `lw.obs.trace.origin_resolved` from [trace](../../trace/README.md)           | `src/eventing/evaluation-processing-definition.pipeline.ts:303` |
| peer subscriber            | `traceCustomEvaluationSync`                                                                    | `lw.obs.trace.span_received` from [trace](../../trace/README.md)             | `src/eventing/evaluation-processing-definition.pipeline.ts:319` |
| peer subscriber            | `traceCollectorEvaluation`                                                                     | `lw.trace.collector_evaluation_received` from [trace](../../trace/README.md) | `src/eventing/evaluation-processing-definition.pipeline.ts:343` |
| peer subscriber            | `logEvaluationResult`                                                                          | `lw.obs.log.record_received` from [log](../../log/README.md)                 | `src/eventing/evaluation-processing-definition.pipeline.ts:349` |
| ClickHouse fold projection | `≈ EvaluationRunFoldProjection.create({ store: this.deps.evalRunStore, })`                     | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:218` |
| ClickHouse fold projection | `≈ EvaluationAnalyticsFoldProjection.create({ store: this.deps.evaluationAnalyticsStore, })`   | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:223` |
| ClickHouse map projection  | `≈ EvaluationAnalyticsRollupMapProjection.create({ store: this.deps.evaluationAnalyticsRollu…` | –                                                                            | `src/eventing/evaluation-processing-definition.pipeline.ts:228` |

### Pipeline `evaluation_provider_spend` (aggregate `evaluation_provider_usage`)

Declared at `src/eventing/evaluation-provider-spend.pipeline.ts:50`. Events: `evaluationUsageWriteRequestedEventSchema`.

| Kind            | Name                          | Handles                                 | Declared at                                             |
| --------------- | ----------------------------- | --------------------------------------- | ------------------------------------------------------- |
| command         | `requestEvaluationUsageWrite` | –                                       | `src/eventing/evaluation-provider-spend.pipeline.ts:55` |
| process manager | `evaluationProviderSpend`     | intents `writeEvaluationUsage` (outbox) | `src/eventing/evaluation-provider-spend.pipeline.ts:56` |

### Tasks

Run by the tasks process, before serve.

| Task                              | Class                              | Declared at                                            |
| --------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `evaluation-redact-stored-errors` | `EvaluationRedactStoredErrorsTask` | `src/tasks/evaluation-redact-stored-errors.task.ts:11` |

## Configuration

| Kind   | Leaf                             | Environment variable                       | Declared at                               |
| ------ | -------------------------------- | ------------------------------------------ | ----------------------------------------- |
| secret | `openAi`                         | `OPENAI_API_KEY`                           | `src/app/evaluation.app.ts:489`           |
| secret | `azureContentSafety`             | `AZURE_CONTENT_SAFETY_KEY`                 | `src/app/evaluation.app.ts:490`           |
| config | `langevalsEndpoint`              | `LANGEVALS_ENDPOINT`                       | `../contract/src/evaluation.config.ts:48` |
| config | `stagingThresholdBytes`          | `LANGEVALS_STAGING_THRESHOLD_BYTES`        | `../contract/src/evaluation.config.ts:49` |
| config | `stagingTtlSeconds`              | `LANGEVALS_STAGING_TTL_SECONDS`            | `../contract/src/evaluation.config.ts:50` |
| config | `evaluationMaxPayloadBytes`      | `EVAL_MAX_PAYLOAD_BYTES`                   | `../contract/src/evaluation.config.ts:51` |
| config | `topicClusteringMaxPayloadBytes` | `TOPIC_CLUSTERING_MAX_PAYLOAD_BYTES`       | `../contract/src/evaluation.config.ts:52` |
| config | `inputsInlineMaxBytes`           | `LANGWATCH_EVAL_INPUTS_INLINE_MAX_BYTES`   | `../contract/src/evaluation.config.ts:56` |
| config | `inputsHardCeilingBytes`         | `LANGWATCH_EVAL_INPUTS_HARD_CEILING_BYTES` | `../contract/src/evaluation.config.ts:60` |
| config | `azureContentSafetyEndpoint`     | `AZURE_CONTENT_SAFETY_ENDPOINT`            | `../contract/src/evaluation.config.ts:64` |
| config | `enablePresidio`                 | `LANGWATCH_ENABLE_PRESIDIO`                | `../contract/src/evaluation.config.ts:65` |
| config | `evaluatorRetryWindowMinutes`    | `LANGWATCH_EVALUATOR_RETRY_WINDOW_MINUTES` | `../contract/src/evaluation.config.ts:69` |
| config | `foldCacheTtlSeconds`            | `LANGWATCH_FOLD_CACHE_TTL_SECONDS`         | `../contract/src/evaluation.config.ts:73` |
| config | `blockLocalHttpCalls`            | `BLOCK_LOCAL_HTTP_CALLS`                   | `../contract/src/evaluation.config.ts:75` |
| config | `allowedProxyHosts`              | `ALLOWED_PROXY_HOSTS`                      | `../contract/src/evaluation.config.ts:76` |
| config | `isSaas`                         | `IS_SAAS`                                  | `../contract/src/evaluation.config.ts:78` |

<!-- readme:generated:end -->
