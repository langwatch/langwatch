# ADR-236: A judge call is a forced tool call, answered with its usage and cost

**Date:** 2026-12-12

**Status:** Accepted

## Context

Online evaluations run their LLM judge in TypeScript on the worker (online evaluations plan,
phase 1.5). The judge needs one structured verdict per trace, conversation or batch, and the
evaluation module has to record what each verdict cost so the daily cap and the cost column on
`evaluation_runs` can read it. Judges also read media: an image or an audio clip from the trace.

`ModelProviderApi.generateStructured` answers only the parsed object, with no usage and no cost,
takes a plain text prompt, and runs `generateObject`. Through the execution proxy handle
(`@ai-sdk/openai-compatible`, no structured outputs) the AI SDK drops the JSON schema from the
request: a real call against Gemini answered keys the schema never named, and the call failed
type validation.

## Decision

Model-provider gains `judgeStructured({ projectId, featureKey, model?, system, messages, schema,
timeoutMs, maxRetries?, temperature? })`, answering `{ object, model, usage, costUsd }`.

- **Wire.** The schema is sent as one tool, `submit_verdict`, and the call forces it
  (`toolChoice: { type: "tool" }`). Tool arguments carry the schema on every OpenAI-compatible
  wire the proxy serves. An answer with no tool call, or arguments the schema rejects, refuses
  as `ai_call_failed`.
- **Wire, for models that refuse a forced tool** (added 2026-12-23, `judgeVerdictWireOf`). Claude
  Opus 5.5, Sonnet 5.5, Fable 5.1 and later answer 400 to a forced tool, so they get the same tool
  with `toolChoice: "auto"` and a last system line that asks for it. Every OpenAI and Azure model
  whose catalogue entry takes a reasoning effort but not effort `none` gets the schema as
  `response_format` and answers JSON. GPT-6 Astra, GPT-6.1 Sol and GPT-6.2 Sol answered 400 to a
  tool on chat completions and 200 to the schema. The same entry covers GPT-5, GPT-5 mini, GPT-5
  nano and the o3 and o4 mini lines: OpenAI has retired those (404 to either), so they were not
  measured, and an Azure deployment of one takes the schema too.
- **Messages.** A user turn is a list of content parts: text, image or audio. Media arrives as
  base64 bytes with a media type; the caller resolves `/api/files` references (through
  `StoredObjectApi`) before the call, so model-provider never reads storage. Assistant turns are
  text only, for few-shot examples.
- **Media check.** When the catalogue lists the resolved model as unable to read an image or
  audio part the message carries, the call refuses as `model_input_unsupported` before the
  provider is asked. A model the catalogue does not list is not refused here. Audio other than
  wav or mp3 refuses the same way, with `meta.mediaTypes`, since the proxy handle cannot send it.
- **Usage.** Disjoint quantities, as the spend ledger counts them (ADR-193): uncached input, cache
  read, cache write, output, and reasoning (a share of output).
- **Cost.** Priced through the one span price cascade (`estimateModelCost`): the project's stored
  cost rules first, then the catalogue. `costUsd` is null, not zero, when nothing prices the
  model, the provider reported no usage, or the project's cost rules could not be read (a rule
  may name the model, so the catalogue price could be wrong). A cap can tell unknown from free.
- **Metering.** The handle is the same metered handle every platform call uses, so the call
  reaches the spend ledger with no extra code.

**Amended 2026-12-23.** `generateStructured` (scenario generation, the trace AI query, Describe
it) picks its first call by the same rule: the answer tool forced, or only asked for on the Claude
models that refuse a forced one. A model that refuses tools while it reasons is asked for JSON at
once, in the system turn and with no response format: OpenAI's strict one refuses the unions and
optional fields a feature's schema may hold. Projects choose any model for these features,
self-hosted ones included, so when the provider's error says it takes no tools or no forced choice,
or a finished reply holds no tool call, the service asks once more for JSON in the same words.
`judgeStructured` has no such second attempt.

## Rationale / Trade-offs

Extending `generateStructured` would change the answer shape for its callers. A separate operation keeps those callers untouched.

A forced tool call costs a few tokens for the tool definition and rules out providers that do
not support tool calling. Every judge model the product offers supports it; the decision model
path (Instant Evals) does not go through this operation.

Pricing at the call, rather than reading the ledger back, gives the evaluation its cost in the
same answer, which the daily cap reservation needs before the next call.

## Consequences

- The evaluation module's LLM judge engine calls `judgeStructured` and stores `costUsd` and the
  usage on the result.
- `modelCostRatesOf` and `customRateAttributesOf` moved from the experiment module to the
  model-provider contract, since two modules now price calls with stored rules.
- A new handled code, `model_input_unsupported`, which the evaluation editor can show as "Text
  only" for a model.

## References

- Related ADRs: ADR-193 (platform call spend), ADR-234 (evaluator engine union), ADR-235 (online
  evaluation query)
- Spec: `modules/model-provider/specs/model-provider-judge-structured.feature`
