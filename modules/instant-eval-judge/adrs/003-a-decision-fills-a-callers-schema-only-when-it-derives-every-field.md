# ADR-003: A decision fills a caller's JSON schema only when it derives every field

**Status:** Proposed

**Behavioural contract:** [A caller's JSON schema is filled from a decision only when nothing is invented](../specs/json-schema-passthrough.feature)

**Related:** [A scenario judgement is routed per criterion](./002-scenario-judgement-is-routed-per-criterion.md) (ADR-002),
and [Instant-eval-judge is a dependency leaf](./001-instant-eval-judge-boundary.md).

## Context

A caller will send an ordinary chat completion with a JSON schema as its response format, and every
backend in the route table has to answer in that shape. An LLM backend writes JSON. A decision
backend returns a probability or a choice and no text, so it can answer only when the whole
object can be derived from that. A wrong guess is valid JSON with a wrong value, which nobody
catches, while a refusal costs one LLM call.

## Decision

1. **One pure function in the contract, `fitInstantEvalJsonSchema`.** The chat endpoint lives in
   the gateway module, which may import only this contract, so the rule sits here. It reads the
   root and each property once, never recurses, never reads the messages and does no IO.
2. **A schema fits when exactly one property is the verdict** (a boolean, or an enum of two or
   more distinct non-blank strings) and every other required property is a constant or the score
   below. Optional properties nothing can fill are left out. Anything else is refused with a name
   from a closed list, which means "send it to an LLM".
3. **Names are used for one thing: whether a number is the probability of yes.** `{"passed": true,
"score": 0.94}` qualifies when the verdict is a boolean named `passed`, `pass` or `success`,
   the number is `score` between 0 and 1 with no other constraint, and the caller wrote no
   description or examples on the root or on any property, no other constant or list of choices sits beside the score,
   no title says more than its property's name, and the root title is absent, the verdict's name or one of `verdict`, `result`, `response`, `output`, `answer` (compared exactly, so `Toxicity` and `OnTopic` refuse the score). `is_toxic` with `score`, `confidence`,
   `probability` or a described score can each mean something else, so they are refused.
4. **Null is never filled.** A nullable verdict is a third answer the model cannot give, and null on
   another field says "there is none", which a decision does not know.
5. **The caller's words travel.** A decision model never sees the schema, so the question carries the
   caller's instructions, the property name, the descriptions, the root title, any title that says
   more than the name, and each constant's value, title and description (written or not), verbatim. The rule does not
   interpret them.
6. **Probabilities are not rounded or clamped.** Yes is a probability of 0.5 or more, as everywhere
   else. An answer that is missing, inconclusive, not finite or outside 0 to 1 is not written.
7. **A verdict an LLM gave is not a probability.** When the router escalates, the verdict reads 1 or 0. Writing that into `score` would invent a number, so `fill({ verdict, answeredBy })` returns
   `not_filled` with `score_not_a_probability` when a score would be written and `answeredBy` is
   `"llm"`. Without a score field an LLM's verdict still fills.
8. **Nothing calls it yet.** On merge no behaviour changes. A corpus of odd and real schemas runs
   on every backend kind with fake upstreams, which proves our mapping and our checking, not that
   a real model obeys a schema. An opt-in live mode exists, capped, and is not run in CI.

9. **A schema that is not valid or not checkable is refused.** A `$schema` or `$id` that is not text
   is `invalid_schema`; a `$schema` naming a draft other than draft-07, 2019-09 or 2020-12 is
   `unsupported_keyword`, because the answer check reads only those.

## Consequences

- Most real schemas are refused, because they ask for reasoning text. That is the rule working.
- The endpoint's author must check an LLM's answer against the caller's original schema; some
  keywords are dropped on one wire.
- A schema whose root is not an object, or that is not a valid schema, cannot go to an LLM either.
