# ADR-004: A completion answers in the caller's JSON schema, by a decision when it fits and an LLM when not

**Status:** Proposed

**Behavioural contract:** [LangWatch models answer an OpenAI client in its own schema](../../../specs/ai-gateway/langwatch-models-chat-responses.feature)
and [A caller's JSON schema is filled from a decision only when nothing is invented](../specs/json-schema-passthrough.feature)

**Related:** [A decision fills a caller's JSON schema only when it derives every field](./003-a-decision-fills-a-callers-schema-only-when-it-derives-every-field.md) (ADR-003),
[A scenario judgement is routed per criterion](./002-scenario-judgement-is-routed-per-criterion.md) (ADR-002),
and ADR-252 (who pays for a LangWatch models call).

## Context

An OpenAI client calls `/v1/chat/completions` or `/v1/responses` with a `langwatch/*` model and a
`json_schema`, and expects a valid answer in that shape. ADR-003 decides when a decision can fill a
schema; most real schemas ask for reasoning text and are refused, and a refused schema had nowhere
to go. The gateway module may import only this contract, so the whole answer is decided here.

## Decision

1. **`complete` is one metered call on `InstantEvalJudgeApi`.** It takes the model's job (instant,
   evals or judge), the instructions, the transcript and the caller's schema, and answers the JSON
   text with the route that wrote it (`decision` or `llm`), its tokens and its price, or a named refusal.
2. **A schema that fits is answered by one `judge` call.** The fitted question goes to `judge` as
   System One and Decisions send theirs (Instant routing for Instant, the `llm_judge` route for Evals and
   Judge), and `fill` writes the verdict. The route reads `llm` when the router escalated to an LLM backend.
3. **A schema that does not fit goes to one LLM call with the caller's schema as its forced tool.** The backends are the LLM backends of the model's own route plan
   for this text, `scenario_judge` for Judge and `llm_judge` for Evals (escalation first, then primary and pair, then their enabled fallbacks), never the
   scenario turn-decision backend: that would tie a public API to scenario settings and escape the
   query hold (ADR-002). A table with none answers `llm_unavailable`, and so does a call where
   every LLM failed before anything was billed: an outage is not the caller's mistake.
4. **Instant has no LLM leg.** It answers with a probability, and a schema it cannot fill is refused as
   `schema_needs_llm`, naming Evals or Judge. A made-up text answer would misrepresent the model.
5. **The LLM's answer is checked against the caller's original schema** with the same checker the
   corpus uses, moved from test code into a service. A caller's `pattern` must be a valid regex but
   is not run, and a schema with `patternProperties` is refused as `schema_unusable`: a caller's
   regex on the shared api can take exponential time. An answer that does not validate is
   incomplete with `answer_not_in_schema`; it is still charged, because the call was made and paid
   for, and the answer carries its usage the way System One's incomplete answer does.
6. **One forced-tool send serves the scenario turn decision and the completion.** Holding the worst
   case, the rate permit, the call and the cost live in one service; there is no second copy.
7. **One completion is one spend row** under the public model id, billed as `model_call` when the
   door says someone pays (ADR-252). A fit whose decision gave nothing writable (no answer, or an
   escalated verdict where a probability was asked, ADR-003 decision 11) is not retried on an LLM: it
   answers as an incomplete, charged call, as System One does today, so a call never writes two rows.
8. **A caller's schema has size limits, checked before the payer and before any compile.** The
   schema is compiled and an answer checked against it on the shared api, so one call could hold
   the event loop for seconds. The gateway refuses, uncharged, a schema with more than 500 values
   (a `$ref` counted as a copy of its target, so reuse cannot multiply the work), nested more than
   128 JSON levels (about 64 nested schemas) or longer than 64 KiB (`json_schema_too_large`). The
   64 KiB follows the agent input schema (ADR-226); 500 values is measured: the slowest shapes it
   allows compile in about 45 ms, where 1,000 took about 100 ms. The rule lives in this contract
   and `isSendable` asks it too. Ajv runs with `inlineRefs: false`, and a completion compiles the
   schema once.
9. **A recursive schema is refused (`json_schema_unsupported`), and so is a `$ref` outside the
   schema.** A recursive schema has no finite copy to count: the model's answer decides how deep
   the check goes, and every path back into the cycle multiplies it per level. A 167-byte schema
   whose two `allOf` branches both refer back took 897 ms on a 24-level answer, doubling with each
   level; `items` beside `contains` does the same. As for agent input schemas (ADR-226), recursion
   is refused rather than bounded. The corpus fixture `recursive-tree` is now refused, not written.
   A `$ref` must be a plain pointer to an existing part of the schema: `#`, or `#/` then parts made
   only of ASCII letters, digits, `_`, `.` and `-`, the `~0`/`~1` escapes, or `$defs`, and never
   `.` or `..`. It is an allow-list because Ajv's URI parser reads other characters its own way (a
   trailing `#`, `%` escapes, U+2028), and would follow a target the count never saw.
10. **`uniqueItems` is checked in one pass.** Ajv compares non-scalar items pair by pair, so the
    answer's length would square the cost (8,000 one-element arrays took about a second). The
    judge replaces the keyword with one that writes each item as JSON with sorted keys into a set:
    the cost follows the answer's size, and equal items are still refused.

## Trade-offs

- **Judge on the gateway uses two routes.** A schema an LLM writes, such as several criteria with a
  verdict, has the shape of a scenario judgement and takes the `scenario_judge` route. A schema that
  fits asks one question, as an evaluator does, and takes the `llm_judge` route with its prompt.
- **The listed tiers reach the gateway beside a flat base price.** A gateway older than this change
  ignores the tiers and lists the first tier as a flat price for the length of a deploy. The higher
  step is charged only from 2027-01-01, so no one is charged above what the list showed.
- **The route header says who answered.** On chat and responses Evals reads `decision` or `llm` by
  the backend that answered; System One keeps its fixed header per model, unchanged.
- **A caller's `pattern` is not checked by us.** The model receives it, but an answer that breaks
  it still completes; running a caller's regex on the shared api would let one call stall it.
- **Recursive schemas are refused, though OpenAI accepts them.** A caller with a tree-shaped
  schema (a comment thread, nested sections) gets `json_schema_unsupported` and must write a fixed
  number of levels out. Accepting them needs the answer check off the event loop with a time
  budget, or a proof that no cycle is entered twice per level; neither is built.
- **Our schema limits are tighter than OpenAI's.** OpenAI takes up to 5,000 properties and
  recursive schemas; ours stop at 500 values with no recursion, because the schema runs on the
  shared api (a flat schema of 3,000 properties overflowed Ajv's stack). A caller with a larger
  schema splits it into several calls; the limits can rise once checking leaves the event loop.
- **A failed fill is not retried.** Retrying on an LLM would answer more calls but write a second
  spend row and charge twice for one answer; the caller retries, or drops the probability field.

## Consequences

- ADR-003 decision 13 ("nothing calls it yet") no longer holds: `complete` calls the rule.
- The corpus of #10591 runs through `complete` on every backend kind with fake upstreams.
- Streaming and idempotent replay stay out (refused by name at the gateway). A virtual key keeps
  its existing provider route and never reaches the completion; only a LangWatch key does. A
  virtual key with LangWatch models switched on (ADR-270) still gets System One and Decisions only:
  adding chat and Responses for it is its own decision (ADR-270 decision 5), not this one's.
