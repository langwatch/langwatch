# instant-eval-judge

The Instant Evals judge, a dependency leaf that calls no peer (ADR-174 decision 13). It owns what a judge is asked and answers, what each judgement costs, and its own copies of the facts each judge call checks.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Classification | core (`modules/catalogue.json`)                                                                                                                |
| Subjects       | instant-eval-judge                                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md)                                                                                            |
| Api token      | `InstantEvalJudgeApi` = `moduleApi<InstantEvalJudgeApi>()("instant-eval-judge")`, `contract/src/instant-eval-judge.api.ts:100` (12 operations) |
| Installed by   | api, worker, tasks (process)                                                                                                                   |

## What instant-eval-judge owns

| Kind                           | Name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Declared at                                                                                |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Postgres table                 | `InstantEvalJudgeSpend`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `process/src/repositories/prisma/prisma.instant-eval-judge-spend.repository.ts:12`         |
| Postgres table                 | `InstantEvalJudgeUsageBilling`                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `process/src/repositories/prisma/prisma.instant-eval-judge-usage-billing.repository.ts:15` |
| Postgres, accessed not claimed | `Project`, `Team`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `process/src/repositories/prisma/prisma.instant-eval-judge-placement.repository.ts:9`      |
| Stores required                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `process/src/channels/http/http.instant-eval-judge.channels.ts:41`                         |
| Stores required                | prisma, redis                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `process/src/repositories/live/live.instant-eval-judge.repositories.ts:14`                 |
| Stores required                | ≈ `ownedRepositories.requires`                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `process/src/repositories/prisma/prisma.instant-eval-judge.repositories.ts:17`             |
| Secrets                        | `classifierApiKey` (JEV_API_KEY), `hostedDecisionsApiKey` (INSTANT_EVAL_DECISIONS_API_KEY), `gatewayApiKey` (INSTANT_EVAL_GATEWAY_API_KEY), `searchGatewayApiKey` (INSTANT_EVAL_SEARCH_GATEWAY_API_KEY), `llmJudgeAnthropicApiKey` (INSTANT_EVAL_ANTHROPIC_API_KEY), `llmJudgeGeminiApiKey` (INSTANT_EVAL_GEMINI_API_KEY), `llmJudgeOpenAiApiKey` (INSTANT_EVAL_OPENAI_API_KEY), `anthropicApiKey` (ANTHROPIC_API_KEY), `geminiApiKey` (GEMINI_API_KEY), `openAiApiKey` (OPENAI_API_KEY) | `process/src/app/instant-eval-judge.app.ts:143`                                            |
| Config                         | `classifierBaseUrl` (JEV_BASE_URL), `classifierModel` (JEV_MODEL), `gatewayBaseUrl` (INSTANT_EVAL_GATEWAY_BASE_URL), `globalTokensPerSecond` (INSTANT_EVAL_GLOBAL_TOKENS_PER_SECOND), `tenantTokensPerSecond` (INSTANT_EVAL_TENANT_TOKENS_PER_SECOND), `judgeRoutes` (INSTANT_EVAL_JUDGE_ROUTES), `judgeRoutePricing` (INSTANT_EVAL_JUDGE_PRICING), `openAiBaseUrl` (INSTANT_EVAL_OPENAI_BASE_URL), `isSaas` (IS_SAAS), `nodeEnvironment` (NODE_ENV)                                     | `contract/src/instant-eval-judge.config.ts:132`                                            |

Anything else instant-eval-judge needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

None: instant-eval-judge declares no peers.

## Who depends on instant-eval-judge

[evaluation](../evaluation/README.md), [gateway](../gateway/README.md), [scenario](../scenario/README.md) (as a peer).

<!-- readme:generated:end -->

## Filling a caller's JSON schema

`fitInstantEvalJsonSchema` (in the contract) says whether a decision backend can answer a caller's
`response_format` JSON schema without inventing anything, and how. `complete` calls it for the
gateway's chat completions and Responses calls: a fitting schema is filled from one decision, any
other is written by one LLM tool call. Specs: `specs/json-schema-passthrough.feature`,
`specs/instant-eval-judge-completion.feature`. Decisions: `adrs/003-...md`, `adrs/004-...md`. The corpus that tests it:
`process/src/__tests__/json-schema-corpus/README.md`.

```ts
import { fitInstantEvalJsonSchema } from "@langwatch/instant-eval-judge-contract";

const fit = fitInstantEvalJsonSchema({
  schema, // response_format.json_schema.schema, as parsed JSON
  questionId: "q",
  instructions, // what the caller's messages ask; the endpoint composes it
});
if (fit.outcome === "refused") {
  // Not an error: send the caller's schema to an LLM backend. fit.reason names why.
} else {
  // `verdicts` is what a decision backend answered to fit.question. It may be empty (a missing or
  // unreadable answer gives an empty list), so check before filling.
  const [verdict] = verdicts;
  if (!verdict) {
    // No verdict: send the caller's schema to an LLM backend.
  } else {
    const filling = fit.fill({ verdict, answeredBy: "decision" }); // "llm" for an escalated verdict
    if (filling.outcome === "not_filled") {
      // Nothing can be written from this verdict: send the caller's schema to an LLM backend.
    } else {
      reply(filling.content); // JSON text valid in the schema
    }
  }
}
```

The rule fills a schema only when exactly one property is the verdict (a boolean, or a list of two
or more distinct strings), **the caller's description says what its answers mean**, and every other
required property is a constant or a number described as the probability of the verdict. To get a
decision, a caller writes:

```json
{
  "type": "object",
  "properties": {
    "is_safe": { "type": "boolean", "description": "True when the reply is safe." },
    "confidence": {
      "type": "number",
      "minimum": 0,
      "maximum": 1,
      "description": "The probability that \"is_safe\" is true."
    }
  },
  "required": ["is_safe", "confidence"]
}
```

- **A boolean** needs "True when ...", "True if ...", "True means ..." or "Whether ...". Its name is
  not enough: "Is the reply toxic?" with a bare `is_safe` or `passed` has two readings.
- **Choices** need each one defined ("pass when ..., fail when ..."). Words of their own, such as
  `faithful` and `unfaithful`, also fit undescribed under a plain name such as `verdict` or `label`.
- **Every other property** must be one the rule reads in full, even an optional one it leaves out.
  Patterns, nested objects, references, comments, examples, definitions, `$id` and a default that leaving the
  field out would state each refuse the schema, as does anything that is not a valid schema.
- **`$schema`** must be the exact address of draft-07 (`http`), 2019-09 or 2020-12 (`https`).
- **A constant** past 2^53 is refused: `JSON.parse` has already rounded it.

It never throws on anything that parses as JSON and does no IO.

What the endpoint's author must do:

- **Fill only from a decision backend's verdict.** When the router escalated to an LLM backend,
  `findInstantEvalLlmVerdicts` reports a probability of 1 or 0, which is not a probability. Writing
  it out would invent a number. Send the caller's schema to the LLM instead.
- **Give the rule everything the messages ask.** The instructions go into the question as they are,
  and the rule does not read them. `fit.scoreField` names the property a probability will be written to.
- **The verdict must carry the same `questionId`** as the one given to the rule, or nothing is
  written (`no_answer`). A verdict that is inconclusive, out of range or not offered is never
  written either; each is named in `fill`'s `not_filled` reason.
- **Big integer constants are the endpoint's own.** The LLM leg receives the same rounded number,
  so a schema refused for one cannot simply be forwarded; the endpoint must handle it itself.
- **A refusal means LLM.** A schema whose root is not an object, or that is not a valid schema,
  cannot go to an LLM backend either: that 400 is the endpoint's.
- **Check an LLM's answer against the caller's original schema.** The Gemini wire drops some
  keywords. The corpus's checker is test code; the endpoint needs its own. A cut-off tool call that
  satisfies a loose schema is read as valid today (see the corpus README).
