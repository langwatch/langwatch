# @langwatch/instant-eval-process

The server half of [instant-eval](../README.md). Instant evaluations: the opt-in, the estimate, and running or cancelling an instant evaluation over sampled data.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("instant-eval").withRepositories(instantEvalRepositories).withChannels(instantEvalChannels).withApi(InstantEvalModule).withTransports(instantEvalRest, instantEvalTrpcTransport).provideMiddlewareContext(…).withEventing(instantEvalEventing).withEventing(instantEvalTraceErasureEventing).withMigrations(…)`, `src/instant-eval.module.ts:20`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`InstantEvalApi`)

Peers call these through the token, declared at `../contract/src/instant-eval.api.ts:158`; nothing else in this package is public.

#### `isEnabled`

Whether this project may run Instant Evals at all.

```typescript
isEnabled(input: { projectId: string }): Promise<boolean>;
```

#### `isReleased`

The product decision alone, whatever the deployment has configured: a released project with no judge still gets the "configure a model" primer.

```typescript
isReleased(input: { projectId: string }): Promise<boolean>;
```

#### `getOptInAccess`

Released or not, and what the refusal popover offers this member: the organization's own switch, a word with their admin, or a word with us.

```typescript
getOptInAccess(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;
```

#### `getSelfHostedJudgeAccess`

A self-hosted organization's judge access for the checkup; no project or member is read.

```typescript
getSelfHostedJudgeAccess(input: { organizationId: string }): Promise<SelfHostedJudgeAccess>;
```

#### `getFreeAllowance`

What is left of the organization's free allowance; null where none bounds it.

```typescript
getFreeAllowance(input: { organizationId: string }): Promise<InstantEvalFreeAllowance>;
```

#### `optIn`

Throws the project's organization's switch; refused where the popover offers us instead.

```typescript
optIn(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;
```

#### `optOut`

Switches the organization's Instant Evals back off from Settings; the hosted service only.

```typescript
optOut(input: { projectId: string; userId: string }): Promise<InstantEvalOptInAccess>;
```

#### `getAccessStatus`

Released or not, and the organization's own switch, as a credential reads it: no member.

```typescript
getAccessStatus(input: { projectId: string }): Promise<InstantEvalAccessStatus>;
```

#### `createRun`

Accepts a statement, holds its price against the free budget, records the run and queues it. Everything after this is the pipeline's.

```typescript
createRun(input: { projectId: string; actor: InstantEvalActor; input: InstantEvalRunInput; }): Promise<InstantEvalRunWire>;
```

#### `estimateRun`

What the run would read and what judging it would cost, judging nothing.

```typescript
estimateRun(input: { projectId: string; actor: InstantEvalActor; input: InstantEvalRunInput; }): Promise<InstantEvalEstimateWire>;
```

#### `cancelRun`

Asks a run to stop. A run that already finished is refused by name.

```typescript
cancelRun(input: { projectId: string; runId: string; requestedByUserId?: string; }): Promise<InstantEvalRunWire>;
```

#### `getSample`

A few of a run's rows, with the text that was judged beside the verdict.

```typescript
getSample(input: { projectId: string; actor: InstantEvalActor; runId: string; rows: number; }): Promise<InstantEvalSampleWire>;
```

#### `findRuns`

The project's runs, newest first. Empty when it has none.

```typescript
findRuns(input: { projectId: string; limit: number; /** With `beforeId`: the two together are the list's cursor. */ before?: Instant; beforeId?: string; }): Promise<InstantEvalRunWire[]>;
```

#### `getRun`

```typescript
getRun(input: { projectId: string; runId: string }): Promise<InstantEvalRunWire>;
```

#### `getResultsPage`

One page of a run's judgements.

```typescript
getResultsPage(input: { projectId: string; runId: string; limit: number; questionId?: string; isMatched?: boolean; status?: InstantEvalJudgmentStatus; cursor?: string; }): Promise<InstantEvalResultsWire>;
```

#### `findRunProgress`

The counters of the runs a client named, dropping ids it may not read. Lenient by design: the read carrying them is the list the user is looking at, and a refusal there would blank the table for a chip matching nothing.

```typescript
findRunProgress(input: { projectId: string; runIds: readonly string[]; }): Promise<InstantEvalRunProgress[]>;
```

#### `classify`

One classification of a peer's own text rather than a run's rows, which is how the trace search bar routes a sentence. A judge that cannot answer skips, so the caller falls back instead of failing the read.

```typescript
classify(input: { projectId: string; /** The caller's organization when it names no project; `projectId` is then its rate share. */ organizationId?: string; text: string; questions: readonly InstantEvalQuestion[]; /** Aborts the judgement when the caller has gone, as a hosted call's request does. */ signal?: AbortSignal; /** Told what a send cost when its usage came only after the call gave it up. */ onLateSpend?: (spend: InstantEvalLateSpend) => void; }): Promise<InstantEvalJudgement>;
```

#### `judgeQuery`

One synchronous query's judged columns, texts in place: holds its price (the token budget at the hold rate, or a routed query's cost ceiling at the markup, ADR-190 d13), judges, records the spend once, then drops the hold. Refuses an exhausted budget or oversized query first.

```typescript
judgeQuery(input: InstantEvalQueryJudgingInput): Promise<InstantEvalQueryJudging>;
```

#### `getJudgeLimits`

The limits of the judge `judgeQuery` sends to, so a caller trims a conversation to them before asking (Alex, 2026-10-08, round 26 CD-4). Published by the judge, never assumed.

```typescript
getJudgeLimits(): InstantEvalClassifierLimits;
```

#### `priceOf`

What a judgement cost LangWatch and what the customer is charged, in USD: its input tokens at the listed rate, or `costNanoUsd`, the summed cost of its calls, when it was routed.

```typescript
priceOf(input: { inputTokens: number; costNanoUsd?: number }): { costUsd: number; priceUsd: number; };
```

#### `recordSpendForHostedCalls`

Main's hosted-call recorder: a Connect licence's judgements, billed to the calling key. It throws where the spend spine is not registered, so the caller keeps the spend and retries.

```typescript
recordSpendForHostedCalls(input: { projectId: string; virtualKeyId: string; inputTokens: number; requests: number; costUsd: number; priceUsd: number; occurredAt: Instant; /** The caller's id for this spend, the same on a retry, so it is billed once. */ batchId?: string; }): Promise<void>;
```

#### `findResultsByTrace`

A trace's kept results for its drawer (ADR-189 section 3): per span, question and judged column the latest judged verdict, else a failed or skipped one; never a monitor's, which shows from evaluation_runs. Empty without reading where `release_instant_eval_results` is off.

```typescript
findResultsByTrace(input: { projectId: string; traceId: string; /** The trace's time window, epoch milliseconds: what prunes the partitions. */ occurredFrom: number; occurredUntil: number; }): Promise<InstantEvalTraceResultWire[]>;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10), with the judge-call count read from `eval_results` (ADR-189).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number; }): Promise<InstantEvalUsageCount>;
```

#### `findMonitorJudgments`

A monitor's kept verdict for this trace, question, judge model and mapped texts (ADR-189 section 5), filed under the question asked: at most one. Empty on a miss, and without reading where `release_instant_eval_results` is off.

```typescript
findMonitorJudgments(input: InstantEvalMonitorJudgment): Promise<InstantEvalVerdict[]>;
```

#### `keepMonitorJudgment`

Keeps what the judge answered a monitor, as `Source = monitor` and its id (ADR-189 section 5); writes nothing where `release_instant_eval_results` is off.

```typescript
keepMonitorJudgment(input: InstantEvalMonitorJudgment & { judgement: InstantEvalMonitorJudgementAnswer }): Promise<void>;
```

#### `findDailyRunCounts`

Runs created in `[since, until)` per project and UTC day; epoch milliseconds. The projects are one organization's, read as one set.

```typescript
findDailyRunCounts(input: { projectIds: readonly string[]; since: number; until: number; }): Promise<InstantEvalDailyRunCount[]>;
```

## REST transport

### `instantEvalRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/instant-eval.rest.ts:64` |
| Base URL    | `/api/v1/instant-evals`                 |
| Addressing  | v1-only                                 |
| Credential  | project                                 |

#### `POST /` · `createInstantEvalRun`

Start a run. The statement is accepted, its questions are derived from the eval functions it projects, and the judging happens on the queue: the answer is the queued run, and its progress is read back from the run endpoint. A statement the query policy refuses, one that projects no TraceId, one that projects no eval function, and a row limit past what the plan allows are all refused before anything is judged. Instead of a statement you may send a target and your questions, and the statement is written for you and handed back on the run; sending both is refused.

Permission `analytics:manage`. Declared at `src/transport/instant-eval.rest.ts:69`.

Answers at `/api/v1/instant-evals`.

```typescript
type Body = z.infer<typeof instantEvalRunInputSchema>; // ../contract/src/instant-eval.schemas.ts:245
type Response = z.infer<typeof instantEvalRunSchema>; // ../contract/src/instant-eval.schemas.ts:430
```

#### `POST /estimate` · `estimateInstantEvalRun`

Estimate a run

Permission `analytics:manage`. Declared at `src/transport/instant-eval.rest.ts:90`.

Answers at `/api/v1/instant-evals/estimate`.

```typescript
type Body = z.infer<typeof instantEvalRunInputSchema>; // ../contract/src/instant-eval.schemas.ts:245
// Response: instantEvalEstimateSchema, ../contract/src/instant-eval.schemas.ts:465
interface Response {
  rows: number;
  isRowsCapped: boolean;
  avgTokens: number;
  totalTokens: number;
  requests: number;
  priceUsd: number;
  isPriceMaximum?: boolean;
  freeBudgetRemainingUsd?: number;
}
```

#### `GET /` · `listInstantEvalRuns`

List the project's runs, newest first. The project comes from the credential, so a run of another project is never listed. Page through them with before, which takes the created time of the oldest run the previous page carried.

Permission `analytics:view`. Declared at `src/transport/instant-eval.rest.ts:110`.

Answers at `/api/v1/instant-evals`.

```typescript
// Query: instantEvalListQuerySchema, ../contract/src/instant-eval.schemas.ts:308
interface Query {
  limit?: number;
  before?: string;
  beforeId?: string;
}
type Response = z.infer<typeof instantEvalRunListSchema>; // ../contract/src/instant-eval.schemas.ts:518
```

#### `GET /access` · `getInstantEvalAccess`

Read the project's Instant Evals access

Permission `analytics:view`. Declared at `src/transport/instant-eval.rest.ts:128`.

Answers at `/api/v1/instant-evals/access`.

```typescript
// Response: instantEvalAccessStatusSchema, ../contract/src/instant-eval.schemas.ts:687
interface Response {
  released: boolean;
  hostedReleased: boolean;
  organizationSwitch: "on" | "off" | "not_offered";
}
```

#### `GET /:id` · `getInstantEvalRun`

Read one run: its status, how many rows it found and judged, how many matched in total and per question, what it could not answer, and the tokens, cost and price the judging came to. An id this project does not hold answers 404 instant_eval_not_found.

Permission `analytics:view`. Declared at `src/transport/instant-eval.rest.ts:138`.

Answers at `/api/v1/instant-evals/:id`.

```typescript
// Params: instantEvalIdParamsSchema, ../contract/src/instant-eval.schemas.ts:264
interface Params {
  id: string;
}
type Response = z.infer<typeof instantEvalRunSchema>; // ../contract/src/instant-eval.schemas.ts:430
```

#### `POST /:id/cancel` · `cancelInstantEvalRun`

Cancel a run

Permission `analytics:manage`. Declared at `src/transport/instant-eval.rest.ts:149`.

Answers at `/api/v1/instant-evals/:id/cancel`.

```typescript
type Params = z.infer<typeof instantEvalIdParamsSchema>; // ../contract/src/instant-eval.schemas.ts:264
// Body: cancelInstantEvalRunBodySchema, ../contract/src/instant-eval.schemas.ts:255
type Body = Record<string, unknown>;
type Response = z.infer<typeof instantEvalRunSchema>; // ../contract/src/instant-eval.schemas.ts:430
```

#### `GET /:id/results` · `listInstantEvalRunResults`

Read a run's results

Permission `analytics:view`. Declared at `src/transport/instant-eval.rest.ts:173`.

Answers at `/api/v1/instant-evals/:id/results`.

```typescript
type Params = z.infer<typeof instantEvalIdParamsSchema>; // ../contract/src/instant-eval.schemas.ts:264
// Query: instantEvalResultsQuerySchema, ../contract/src/instant-eval.schemas.ts:338
interface Query {
  questionId?: string;
  matched?: "0" | "1" | "true" | "yes" | "false" | "no";
  status?: "judged" | "skipped" | "failed";
  limit?: number;
  cursor?: string;
}
type Response = z.infer<typeof instantEvalResultsSchema>; // ../contract/src/instant-eval.schemas.ts:531
```

#### `GET /:id/sample` · `sampleInstantEvalRun`

Sample a run

Permission `analytics:view`. Declared at `src/transport/instant-eval.rest.ts:198`.

Answers at `/api/v1/instant-evals/:id/sample`.

```typescript
type Params = z.infer<typeof instantEvalIdParamsSchema>; // ../contract/src/instant-eval.schemas.ts:264
// Query: instantEvalSampleQuerySchema, ../contract/src/instant-eval.schemas.ts:354
interface Query {
  n?: number;
}
type Response = z.infer<typeof instantEvalSampleSchema>; // ../contract/src/instant-eval.schemas.ts:542
```

## tRPC transport

### `instantEval`

Contract `../contract/src/instant-eval.trpc.ts:26`, router `src/transport/instant-eval.trpc.ts:53`.

| Procedure                    | Kind     | Gate                                            | Input                                     | Output                               |
| ---------------------------- | -------- | ----------------------------------------------- | ----------------------------------------- | ------------------------------------ |
| `instantEval.estimate`       | mutation | Permission `analytics:manage`                   | `explorerInstantEvalRunSchema`            | `instantEvalEstimateSchema`          |
| `instantEval.start`          | mutation | Permission `analytics:manage`                   | `explorerInstantEvalRunSchema`            | `explorerInstantEvalProgressSchema`  |
| `instantEval.cancel`         | mutation | Permission `analytics:manage`                   | `explorerInstantEvalRunIdSchema`          | `explorerInstantEvalProgressSchema`  |
| `instantEval.get`            | query    | Permission `analytics:view`                     | `explorerInstantEvalRunIdSchema`          | `explorerInstantEvalProgressSchema`  |
| `instantEval.access`         | query    | Permission `analytics:view`                     | `explorerInstantEvalProjectSchema`        | `instantEvalOptInAccessSchema`       |
| `instantEval.freeAllowance`  | query    | Permission `organization:view`                  | inline                                    | `instantEvalFreeAllowanceSchema`     |
| `instantEval.enable`         | mutation | Permission `organization:manage, via projectId` | `explorerInstantEvalProjectSchema`        | `instantEvalOptInAccessSchema`       |
| `instantEval.disable`        | mutation | Permission `organization:manage, via projectId` | `explorerInstantEvalProjectSchema`        | `instantEvalOptInAccessSchema`       |
| `instantEval.classifySearch` | mutation | Permission `analytics:view`                     | `explorerSearchClassificationInputSchema` | `explorerSearchClassificationSchema` |

```typescript
// instantEval.estimate
type Input = z.infer<typeof explorerInstantEvalRunSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:41
type Output = z.infer<typeof instantEvalEstimateSchema>; // ../contract/src/instant-eval.schemas.ts:465

// instantEval.start
type Input = z.infer<typeof explorerInstantEvalRunSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:41
// Output: explorerInstantEvalProgressSchema, ../contract/src/instant-eval-explorer.schemas.ts:86
interface Output {
  id: string;
  status: "queued" | "planning" | "running" | "finished" | "failed" | "cancelled";
  total: number | null;
  progress: number;
  matched: number | null;
  failed: number;
  skipped: number;
  error: string | null;
  priceUsd: number;
  finishedAtMs: number | null;
}

// instantEval.cancel
// Input: explorerInstantEvalRunIdSchema, ../contract/src/instant-eval-explorer.schemas.ts:62
interface Input {
  projectId: string;
  runId: string;
}
type Output = z.infer<typeof explorerInstantEvalProgressSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:86

// instantEval.get
type Input = z.infer<typeof explorerInstantEvalRunIdSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:62
type Output = z.infer<typeof explorerInstantEvalProgressSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:86

// instantEval.access
// Input: explorerInstantEvalProjectSchema, ../contract/src/instant-eval-explorer.schemas.ts:51
interface Input {
  projectId: string;
}
type Output = z.infer<typeof instantEvalOptInAccessSchema>; // ../contract/src/instant-eval.schemas.ts:663

// instantEval.freeAllowance
// Input: inline, ../contract/src/instant-eval.trpc.ts:59
interface Input {
  organizationId: string;
}
// Output: instantEvalFreeAllowanceSchema, ../contract/src/instant-eval.schemas.ts:480
interface Output {
  allowance: {
    budgetUsd: number;
    remainingUsd: number;
  } | null;
}

// instantEval.enable
type Input = z.infer<typeof explorerInstantEvalProjectSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:51
type Output = z.infer<typeof instantEvalOptInAccessSchema>; // ../contract/src/instant-eval.schemas.ts:663

// instantEval.disable
type Input = z.infer<typeof explorerInstantEvalProjectSchema>; // ../contract/src/instant-eval-explorer.schemas.ts:51
type Output = z.infer<typeof instantEvalOptInAccessSchema>; // ../contract/src/instant-eval.schemas.ts:663

// instantEval.classifySearch
// Input: explorerSearchClassificationInputSchema, ../contract/src/instant-eval-explorer.schemas.ts:109
interface Input {
  projectId: string;
  text: string;
  timeRange: {
    from: number;
    to: number;
  };
  activeQuery?: string;
  lensId?: string;
  isLangyAvailable?: boolean;
}
// Output: explorerSearchClassificationSchema, ../contract/src/instant-eval-explorer.schemas.ts:124
interface Output {
  classified: string | null;
  isInstantEvalAvailable: boolean;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `instant_eval_processing` (aggregate `instant_eval_run`)

Declared at `src/eventing/instant-eval-processing.pipeline.ts:63`. Events: `instantEvalRequestedEventSchema`, `instantEvalPlannedEventSchema`, `instantEvalPageJudgedEventSchema`, `instantEvalCancelRequestedEventSchema`, `instantEvalFinishedEventSchema`, `instantEvalLatePageBilledEventSchema`, `instantEvalSpendBesideBilledEventSchema`, `instantEvalPageFailedEventSchema`.

| Kind                | Name                                                                    | Handles                                                        | Declared at                                           |
| ------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| command             | `requestRun`                                                            | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:80` |
| command             | `recordPlanned`                                                         | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:81` |
| command             | `recordPageJudged`                                                      | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:82` |
| command             | `requestCancel`                                                         | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:88` |
| command             | `recordFinished`                                                        | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:89` |
| command             | `recordLatePageBilled`                                                  | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:90` |
| command             | `recordSpendBesideBilled`                                               | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:91` |
| command             | `recordPageFailed`                                                      | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:92` |
| process manager     | `instantEval`                                                           | intents `billLatePage`, `finish`, `judgePage`, `plan` (outbox) | `src/eventing/instant-eval-processing.pipeline.ts:93` |
| Postgres projection | `≈ createInstantEvalRunProjection({ store: deps.instantEvalRunStore })` | –                                                              | `src/eventing/instant-eval-processing.pipeline.ts:79` |

### Pipeline `instant_eval_trace_erasure` (aggregate `instant_eval_trace_erasure`)

Declared at `src/eventing/instant-eval-trace-erasure.pipeline.ts:169`. Events: `instantEvalTraceRowsErasedEventSchema`, `instantEvalTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                               |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/instant-eval-trace-erasure.pipeline.ts:174` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/instant-eval-trace-erasure.pipeline.ts:175` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/instant-eval-trace-erasure.pipeline.ts:176` |

## Configuration

| Kind   | Leaf               | Environment variable              | Declared at                                 |
| ------ | ------------------ | --------------------------------- | ------------------------------------------- |
| config | `classifier`       | `INSTANT_EVAL_CLASSIFIER`         | `../contract/src/instant-eval.config.ts:10` |
| config | `isBounded`        | `INSTANT_EVAL_BOUNDED`            | `../contract/src/instant-eval.config.ts:19` |
| config | `queryTokenBudget` | `INSTANT_EVAL_QUERY_TOKEN_BUDGET` | `../contract/src/instant-eval.config.ts:21` |
| config | `isSaas`           | `IS_SAAS`                         | `../contract/src/instant-eval.config.ts:26` |
| config | `nodeEnvironment`  | `NODE_ENV`                        | `../contract/src/instant-eval.config.ts:28` |

<!-- readme:generated:end -->
