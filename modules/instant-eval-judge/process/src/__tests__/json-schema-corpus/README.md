# JSON schema corpus

Odd and real JSON schemas, run on every judge backend kind, to check the rule that fits a caller's
schema to a decision (`fitInstantEvalJsonSchema`, in the contract) and our checking of answers.
Nothing here is shipped: the corpus is test code, and nothing in production calls the rule yet.
Spec: `specs/json-schema-passthrough.feature`. Decision: `adrs/003-...md`.

## What the offline run proves, and what it does not

It proves our mapping and our checking. For each fixture and each of the five backend kinds, the
real HTTP channel talks to a fake upstream (undici `MockAgent`, network disabled), the answer is
written out as JSON, parsed, checked against the caller's own schema with ajv, compared with the
JSON written by hand beside the fixture, and its verdict compared with the one the backend gave.
Bad answers (broken JSON, wrong type, missing field, prose, refusal, cut-off, a number too large for JSON) end in a named failure,
never a valid result, and two controls (a flipped verdict, a fill with a wrong field) show the
checks can fail.

It does **not** show that a real model obeys a schema: the fakes only return what we tell them to.
Streaming is not covered: no judge backend streams. `format` is an annotation here, not checked
(`validateFormats: false`). The corpus never runs in a way that spends money.

## Files

| File                                                                     | What it holds                                                                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `fixture-types.ts`                                                       | The fixture type: schema, instructions, source, expected decision, hand-written examples                                                   |
| `hand-made-*.fixtures.ts`                                                | Hand-made schemas that fit and that are refused                                                                                            |
| `wrong-fill-*.fixtures.ts`                                               | Pairs of instructions and schema where a wrong fill is conceivable: refused, or right                                                      |
| `deepeval`, `ragas`, `promptfoo`, `openai`, `scenario` `.fixtures.ts`    | The real schemas                                                                                                                           |
| `fake-upstreams.ts`                                                      | One fake per backend kind, good and bad answers; a `Record` over the kinds, so a new kind fails `tsc` until it has one                     |
| `../../services/instant-eval-json-schema-answer.service.ts` (production) | Text or a tool's input, parsed JSON, ajv, then a named failure: `no_answer`, `not_json`, `schema_not_checkable` or `does_not_match_schema` |
| `run-decision-kind.ts`, `run-llm-kind.ts`, `ask-llm-directly.ts`         | Run a fixture on a kind through the real channel                                                                                           |
| `live-*.ts`, `run-live.ts`                                               | The opt-in live mode                                                                                                                       |
| `THIRD-PARTY-NOTICES.md`                                                 | Licences of the real sources                                                                                                               |

The rule on the corpus and the live run's cost are unit tests. The suites that go through the HTTP
channels are integration tests: `pnpm --filter @langwatch/instant-eval-judge-process test:integration src/__tests__/json-schema-corpus`
runs them alone, and they need no datastore.

## Real schemas

23 real schemas from five sources, each with its public URL at a full commit, its path and its
licence. Pydantic classes (DeepEval, Ragas, the Cookbook's models) were not typed in: the schema
is what Pydantic 2.12.5 prints for the pinned class (Python 3.12, `uv`, an isolated environment
outside the checkout, `python -I`), and `derivedBy` on each fixture says how. DeepEval modules
that import only `typing` and `pydantic` were run whole; for Ragas and the Cookbook only the
class definitions were run, taken with `ast`, with Pydantic and `typing` as their whole namespace.

**1 of the 23 real schemas fits**: DeepEval's two-way `faithful` or `unfaithful` verdict with an
optional reason. Two more are only a verdict and are refused because nothing says what it means: a
bare `on_topic` boolean, and an `answer` of `A` to `D`. The other 20 ask for reasoning text, a nested
value, a bare number or a reference, which a decision cannot write. That is the rule working: a
refusal costs one LLM call, a wrong guess is valid JSON with a wrong value that nobody catches.

| Source                               | In the corpus | Licence    |
| ------------------------------------ | ------------- | ---------- |
| DeepEval                             | 6             | Apache-2.0 |
| Ragas                                | 6             | Apache-2.0 |
| promptfoo                            | 6             | MIT        |
| OpenAI Cookbook (not the docs pages) | 4             | MIT        |
| Scenario SDK 1.8.2                   | 1             | Apache-2.0 |

### Left out, and why

- DeepEval metric schemas that import `deepeval.metrics.base_metric` (the `YesNo` enums of the
  bias, toxicity, faithfulness, answer relevancy and contextual precision metrics): they cannot
  run without installing the whole package.
- Ragas models that need the package's prompt classes. Only the output models were taken.
- Other DeepEval red-team boolean models: the same shape as the one kept.
- promptfoo's `llm-rubric` grader asks for `{reason, pass, score}` in the prompt text and has no
  schema, so there is nothing of theirs to take and none was written for them. Its Decisions
  examples configure a provider and are not schemas. `nested_response_format.json` points at a
  file already kept (`event_schema.json`), and `response_format.json` repeats it.
- OpenAI documentation pages: their terms are unlikely to allow copying, so the same examples
  come from the MIT-licensed Cookbook notebook, and are labelled as the Cookbook.
- The Scenario SDK builds its tools with zod at run time, so there is no schema file in the SDK.
  The one kept is `support/scenario-sdk-finish-test.json`, captured from SDK 1.8.2 and kept in
  this repository; every description in it equals the SDK's constants at the pinned commit. The
  turn-decision tools take no arguments and are not covered. The Python SDK is not covered.

## Known limit on main, not fixed here

The tool-call reader ignores Anthropic's `stop_reason` and Gemini's `finishReason`, and reads an
OpenAI call with empty arguments as `{}`. A cut-off answer that still satisfies a loose schema (all
fields optional) therefore passes our check. `json-schema-bad-answers.integration.test.ts` pins this as
today's behaviour, one test per wire. The endpoint's author needs to know before trusting a
tool-call answer, and should check it against the caller's original schema (the Gemini wire drops
`$schema` and `additionalProperties`).

## The live mode

Off by default and never in CI. It runs the same corpus on real backends from a shell:

```
pnpm --filter @langwatch/instant-eval-judge-process corpus:live --live --max-usd <n>
```

It refuses before any send, with one line saying why, unless all of these hold: `--live`;
`--max-usd` is a number above 0 and at most the in-code ceiling of 5 USD (no default, no
environment override); `CI` is unset; `INSTANT_EVAL_JUDGE_ROUTES` and
`INSTANT_EVAL_JUDGE_PRICING` parse with the contract's schemas; every enabled backend has a price
and a key; and the **worst case** of the whole run fits under the cap. Keys come from the shell
environment only, through the secrets chain's `withEnv()`, never from the workspace `.env`, and are
never printed.

Worst case per call: a token per UTF-8 byte of the request body, at the dearer of the base and
long-context input rates, plus the whole output cap (the backend's own, at most 4,000), and five
sends for the hosted classifier, which may retry. Calls run one at a time; before each, the run
stops if the spend plus that call's worst case would pass the cap; after each, it adds what the
call reported, or its whole worst case when the input tokens, or output tokens that have a price, were
not read. The result is a table by fixture,
backend and role (conforms, same verdict, cost) with no answer text. "Same verdict" compares the
schema call with the direct question on an LLM backend, and is reported, not failed: a model may
answer differently twice.

### Estimate for one full run (not run, and not to be run until a person approves it)

At the list prices in the repo's catalogue (USD per million tokens in and out: hosted classifier
0.042 and 0, Decisions 0.10 and 0, two LLM kinds 0.10 and 0.50, the long-context LLM kind 0.75 and
3.75), for the 165 fixtures here: 613 calls (35 on each decision kind, 181 on each LLM kind, which
takes every sendable schema and asks the fitting ones twice).

|            | Input per call   | Output per call  | USD        |
| ---------- | ---------------- | ---------------- | ---------- |
| Expected   | about 700 tokens | about 400 tokens | about 0.39 |
| Worst case | a token per byte | 4,000 tokens     | about 3.62 |

The figure printed by the run is the authority. A cap of **4 USD** clears the worst case; at 3 USD
the run refuses to start, which is the guard working.

## CI

No workflow changed. `langwatch-app-ci.yml` runs on `modules/**`, and `package-suites` runs each
package's `test` and `test:integration` scripts, so the suites here run whenever the contract, the judge module or
the corpus changes. `nx show projects --affected --files=<file>` lists
`@langwatch/instant-eval-judge-process` for a contract file (the rule), for `corpus.ts` and for a
process rule, and `nx.json` gives `test` the input `^runtimeReads`, so a contract change also
invalidates the cached process suite. `corpus:live` is not a script name `package-suites` picks.
One caveat: a **draft** pull request skips `package-suites`, so the corpus runs once the pull
request is ready for review.

The rule gives a refused schema no question, so there is nothing to send to a decision backend. No
test here claims more: that the endpoint sends none is for the endpoint's own test. An LLM backend
does get refused schemas, which is where they belong.
