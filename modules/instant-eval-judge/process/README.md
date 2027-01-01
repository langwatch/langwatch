# @langwatch/instant-eval-judge-process

The server half of [instant-eval-judge](../README.md). It keeps the judge's own copies of the facts each judge call checks: each project's organization, whether the meter bills an organization, and the judge's spend.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("instant-eval-judge").withRepositories(instantEvalJudgeRepositories).withChannels(instantEvalJudgeChannels).withApi(InstantEvalJudgeModule).withEventing(instantEvalJudgeFactsEventing).withEventing(instantEvalJudgeSpendEventing).withEventing(instantEvalJudgeOwnModelSpendEventing)`, `src/instant-eval-judge.module.ts:18`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`InstantEvalJudgeApi`)

The judge call and the cloud classifier behind it (ADR-174 decisions 10, 13). It has no peer: what it checks before each call comes from its own copies of its peers' facts, and the hosted model switches from a channel bound to feature flags.

Peers call these through the token, declared at `../contract/src/instant-eval-judge.api.ts:26`; nothing else in this package is public.

#### `isClassifierConfigured`

Whether LangWatch's hosted judge answers here: the classifier key, or on Cloud a route table whose search slots can be called. Instant Evals asks this on its first call to choose it or Connect, since a peer Api cannot be called at startup.

```typescript
isClassifierConfigured(): Promise<boolean>;
```

#### `classify`

One classification with LangWatch's key, priced by nobody: runs and judged queries record theirs through `recordSpend`, and the search bar records none (ADR-144). Skips as `classifier_not_configured` where there is no key.

```typescript
classify(input: InstantEvalClassification): Promise<InstantEvalJudgement>;
```

#### `judge`

One metered judge call: cloud only, unknown project, budget, classify, price, priced event. A refusal is returned, never thrown, and calls no classifier. With an own decision model it only classifies, at no price (ADR-182 decision 7).

```typescript
judge(input: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer>;
```

#### `judgeScenario`

One metered scenario judge call, on LangWatch Cloud only: each criterion is routed alone as a `scenario_judge` question and the call is recorded as one priced fact. A refusal or an unavailable judge is returned, never thrown, and a verdict is never made up.

```typescript
judgeScenario(input: InstantEvalScenarioJudgeCall): Promise<InstantEvalScenarioJudgeAnswer>;
```

#### `complete`

One metered completion in the caller's JSON schema (ADR-004): one `judge` call filled when the schema fits, else one LLM call with the schema as its forced tool. Refusals are returned.

```typescript
complete(input: InstantEvalJudgeCompletionCall): Promise<InstantEvalJudgeCompletionAnswer>;
```

#### `isScenarioJudgeConfigured`

Whether this install's route table can answer a scenario judge: it names a turn decision backend an enabled LLM backend can take. A run is refused before it starts where not.

```typescript
isScenarioJudgeConfigured(): Promise<boolean>;
```

#### `recordSpend`

Prices and records what an Instant Evals run or judged query spent, under the organization the caller resolved, so no project is looked up (ADR-174 decision 13). Throws when the priced fact cannot be stored, so a run's finish retries onto the same request id.

```typescript
recordSpend(input: InstantEvalJudgeSpendRecord): Promise<void>;
```

#### `queryHoldPricing`

An unrouted judged query's hold rates (ADR-190 d7): the hosted classifier's where it answers the query, else the dearest base input rate a search or LLM-judge route could reach. A routed query is held at its cost ceiling instead (ADR-190 d13).

```typescript
queryHoldPricing(): Promise<InstantEvalPricing>;
```

#### `routedSearchCall`

Whether these questions really route with the search route, and the most it can cost us. Unrouted off Cloud, with no question, for a call `coverage` leaves out, or where the table reaches only the hosted classifier: callers then send no route (ADR-190 decision 18).

```typescript
routedSearchCall(input: InstantEvalRoutedSearchCallInput): Promise<InstantEvalRoutedSearchCall>;
```

#### `routedJudgeEstimate`

What a call is expected to be charged before it runs: its planned legs at the route table's prices, by the charge's own rules (ADR-190 decision 3). A call with no route takes the one `judge` would give it. Unrouted off Cloud, with no question or for a kind the table skips.

```typescript
routedJudgeEstimate(input: InstantEvalRoutedJudgeEstimateInput): Promise<InstantEvalRoutedJudgeEstimate>;
```

#### `copyLedgerSpend`

Copies one confirmed Instant Evals row of the gateway ledger into the judge's own spend, for the spend catch-up (ADR-174 decision 17). A request the judge already holds is kept as it is.

```typescript
copyLedgerSpend(input: InstantEvalJudgeLedgerSpend): Promise<InstantEvalJudgeLedgerSpendCopy>;
```

#### `getSpendTotal`

What the organization's Instant Evals spend rows add up to, read afresh: the total a run's or a judged query's free budget counts, since a row lands here before the gateway ledger and releases the hold that stood for it (ADR-174 decision 8).

```typescript
getSpendTotal(input: { organizationId: string }): Promise<InstantEvalJudgeSpendTotal>;
```

#### `getMonthlyMaximum`

The monthly maximum staff set; null when none is, or the organization is billed by usage.

```typescript
getMonthlyMaximum(input: { organizationId: string; }): Promise<{ monthlyMaximumUsd: number | null }>;
```

#### `setMonthlyMaximum`

Staff's fixed monthly maximum, in place of the free budget an organization has in total; null brings the free budget back. An organization billed by usage stays without a maximum.

```typescript
setMonthlyMaximum(input: InstantEvalJudgeMonthlyMaximumWrite): Promise<InstantEvalJudgeMonthlyMaximum>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

None: this module declares no tRPC router.

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `instant_eval_judge_facts` (aggregate `global`)

Declared at `src/eventing/instant-eval-judge-facts.pipeline.ts:32`.

| Kind            | Name                                  | Handles                                                                                          | Declared at                                            |
| --------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| peer subscriber | `instantEvalJudgeUsageBillingChanged` | `lw.billing.usage_billing_changed` from [billing](../../../enterprise/modules/billing/README.md) | `src/eventing/instant-eval-judge-facts.pipeline.ts:39` |

### Pipeline `instant_eval_judge_own_model_spend` (aggregate `instant_eval_judge_own_model_usage`)

Declared at `src/eventing/instant-eval-judge-own-model-spend.pipeline.ts:51`. Events: `ownModelUsageWriteRequestedEventSchema`.

| Kind            | Name                            | Handles                               | Declared at                                                      |
| --------------- | ------------------------------- | ------------------------------------- | ---------------------------------------------------------------- |
| command         | `requestOwnModelUsageWrite`     | –                                     | `src/eventing/instant-eval-judge-own-model-spend.pipeline.ts:56` |
| process manager | `instantEvalJudgeOwnModelSpend` | intents `writeOwnModelUsage` (outbox) | `src/eventing/instant-eval-judge-own-model-spend.pipeline.ts:57` |

### Pipeline `instant_eval_judge_spend` (aggregate `instant_eval_judge_spend`)

Declared at `src/eventing/instant-eval-judge-spend.pipeline.ts:62`. Events: `instantEvalJudgeSpendPricedEventSchema`.

| Kind            | Name                       | Handles                                                                                                                                                      | Declared at                                            |
| --------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| command         | `recordSpendPriced`        | –                                                                                                                                                            | `src/eventing/instant-eval-judge-spend.pipeline.ts:67` |
| process manager | `instantEvalJudgeSpend`    | every 1 d (`INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneInstantEvalJudgeSpend`, `recordInstantEvalJudgeSpend` (outbox) | `src/eventing/instant-eval-judge-spend.pipeline.ts:68` |
| subscriber      | `instantEvalJudgeSpendRow` | `lw.instant_eval_judge.spend_priced` from [instant-eval-judge](../README.md)                                                                                 | `src/eventing/instant-eval-judge-spend.pipeline.ts:87` |

## Configuration

| Kind   | Leaf                      | Environment variable                    | Declared at                                        |
| ------ | ------------------------- | --------------------------------------- | -------------------------------------------------- |
| secret | `classifierApiKey`        | `JEV_API_KEY`                           | `src/app/instant-eval-judge.app.ts:143`            |
| secret | `hostedDecisionsApiKey`   | `INSTANT_EVAL_DECISIONS_API_KEY`        | `src/app/instant-eval-judge.app.ts:144`            |
| secret | `gatewayApiKey`           | `INSTANT_EVAL_GATEWAY_API_KEY`          | `src/app/instant-eval-judge.app.ts:145`            |
| secret | `llmJudgeAnthropicApiKey` | `INSTANT_EVAL_ANTHROPIC_API_KEY`        | `src/app/instant-eval-judge.app.ts:146`            |
| secret | `llmJudgeGeminiApiKey`    | `INSTANT_EVAL_GEMINI_API_KEY`           | `src/app/instant-eval-judge.app.ts:147`            |
| secret | `llmJudgeOpenAiApiKey`    | `INSTANT_EVAL_OPENAI_API_KEY`           | `src/app/instant-eval-judge.app.ts:148`            |
| secret | `anthropicApiKey`         | `ANTHROPIC_API_KEY`                     | `src/app/instant-eval-judge.app.ts:149`            |
| secret | `geminiApiKey`            | `GEMINI_API_KEY`                        | `src/app/instant-eval-judge.app.ts:150`            |
| secret | `openAiApiKey`            | `OPENAI_API_KEY`                        | `src/app/instant-eval-judge.app.ts:151`            |
| config | `classifierBaseUrl`       | `JEV_BASE_URL`                          | `../contract/src/instant-eval-judge.config.ts:132` |
| config | `classifierModel`         | `JEV_MODEL`                             | `../contract/src/instant-eval-judge.config.ts:140` |
| config | `gatewayBaseUrl`          | `INSTANT_EVAL_GATEWAY_BASE_URL`         | `../contract/src/instant-eval-judge.config.ts:146` |
| config | `globalTokensPerSecond`   | `INSTANT_EVAL_GLOBAL_TOKENS_PER_SECOND` | `../contract/src/instant-eval-judge.config.ts:154` |
| config | `tenantTokensPerSecond`   | `INSTANT_EVAL_TENANT_TOKENS_PER_SECOND` | `../contract/src/instant-eval-judge.config.ts:159` |
| config | `judgeRoutes`             | `INSTANT_EVAL_JUDGE_ROUTES`             | `../contract/src/instant-eval-judge.config.ts:167` |
| config | `judgeRoutePricing`       | `INSTANT_EVAL_JUDGE_PRICING`            | `../contract/src/instant-eval-judge.config.ts:180` |
| config | `openAiBaseUrl`           | `INSTANT_EVAL_OPENAI_BASE_URL`          | `../contract/src/instant-eval-judge.config.ts:194` |
| config | `isSaas`                  | `IS_SAAS`                               | `../contract/src/instant-eval-judge.config.ts:202` |
| config | `nodeEnvironment`         | `NODE_ENV`                              | `../contract/src/instant-eval-judge.config.ts:204` |

<!-- readme:generated:end -->
