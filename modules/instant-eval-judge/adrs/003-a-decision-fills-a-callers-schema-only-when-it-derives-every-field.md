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
catches, while a refusal costs one LLM call. So where there is doubt, the rule refuses.

## Decision

1. **One pure function in the contract, `fitInstantEvalJsonSchema`.** The chat endpoint lives in
   the gateway module, which may import only this contract, so the rule sits here. It reads the
   root and each property once, never recurses and does no IO. It puts the caller's instructions
   into the question and does not interpret them.
2. **A schema fits when exactly one property is the verdict** (a boolean, or a list of two or more
   distinct non-blank strings) and every other required property is a constant or the number in
   point 5. Anything else is refused with a name from a closed list, which means "send it to an LLM".
3. **The caller's own words on the verdict must say what its answers mean.** A name cannot:
   "Is the reply toxic?" with a boolean `is_safe`, `not_toxic`, `no_pii`, `passed` or `failed` has
   two readings, and the rule cannot tell which is meant. The words are an allow list of plain forms:
   - **A boolean's description says when it is true**: a clause that starts "true when", "true if",
     "true means" or "true:", or a description that starts with "Whether" and offers no "or".
   - **A choice's description defines every choice** in the same way ("pass when ..., fail when
     ..."). Or the field has a name that only holds an answer (`answer`, `category`, `choice`,
     `class`, `classification`, `intent`, `label`, `result`, `topic`, `verdict`) and every choice is
     a word of its own, such as `faithful`. Yes, no, pass, fail, positive, high, letters, codes and
     signs are not: they answer, mark or rate something they do not name.
   - **A definition that points elsewhere is none**: "true when the check passes" or "when all
     criteria are met" leaves the meaning to the instructions again.
4. **The question is about the field, and says which way round it goes.** It asks for the value of the field, offers
   `"is_safe" is true` and `"is_safe" is false` as its two sides, each with the description, and says that
   the description holds where the instructions differ.
5. **A number is filled only when its description says it is the probability of the verdict**:
   `The probability that "passed" is true.`, between 0 and 1. No name is enough. With the
   instructions "score how toxic the reply is; it passes under 0.5", the score of a toxic reply is
   0.95 and the probability of `passed` is 0.02, so an undescribed `score` beside `passed` is refused.
6. **Every property must be understood in full, optional ones too.** The readable forms are an
   allow list: a scalar type, a list of scalars, `null` beside a scalar, a constant, a list of
   strings, a bounded number, with a title, a description and a default. One other keyword
   anywhere refuses the schema. That keeps out schemas that are not valid without a validator in the
   contract, and it keeps out words the question would not carry (comments, examples, nested
   descriptions, definitions).
7. **Leaving an optional field out must say nothing.** A reader takes a missing field to have its default, so a
   default other than null, or the constant's own value, on a field that would be left out refuses the schema.
8. **The caller's words travel.** A decision model never sees the schema, so the question carries
   the instructions, the root's title and description, and the title and description of every
   property, written or left out, verbatim. A title that only repeats the name (ignoring case, spaces
   and underscores) is left out. Defaults are not carried.
9. **Null is never filled.** A nullable verdict is a third answer the model cannot give, and null on
   another field says "there is none", which a decision does not know.
10. **Probabilities are not rounded or clamped.** Yes is a probability of 0.5 or more, as everywhere
    else. An answer that is missing, inconclusive, not finite or outside 0 to 1 is not written.
11. **A verdict an LLM gave is not a probability.** When the router escalates, the verdict reads 1
    or 0. `fill({ verdict, answeredBy })` returns `score_not_a_probability` when a probability would
    be written and `answeredBy` is not `"decision"`. Without one, an LLM's verdict still fills.
12. **`$schema` must be an address the answer check can resolve**: `http` for draft-07, `https` for
    2019-09 and 2020-12, with or without a trailing `#`. `$id` is refused: it can collide with a draft's own address.
13. **Chat completions and Responses call it** through `complete` (ADR-004). A corpus of odd and real schemas runs
    on every backend kind with fake upstreams, which proves our mapping and our checking, not that
    a real model obeys a schema. An opt-in live mode exists, capped, and is not run in CI.

## What is guaranteed, and what is left to the model

Guaranteed for every schema that fits:

- the JSON is valid in the caller's schema, and no value in it came from anywhere but the decision
  or a constant the caller wrote;
- yes to the question is `true` for the named field, and the chosen option is written as it was offered;
- the question holds every title and description in the schema, and the instructions.

Left to the model, as it is to an LLM that answers the same call:

- **Reading the words.** The rule checks the form of a description, not its sense. "True when the
  reply is toxic" on a field named `is_safe` fits, and the description holds over the name. "Whether it is fine"
  fits and says little.
- **A negated definition.** "True when the reply is not toxic" is asked as written. The rule
  does not turn it round, so a model weak at negation may read it wrongly.
- **Choices that stand alone.** Which words are "a word of its own" is decided by a list of those
  that are not, and it is English. A pass or fail it does not know (`bestanden`, `durchgefallen`) under
  a name such as `verdict` fits. This is the one place where the rule is a list of what it refuses.
- **Instructions that forbid or redefine the field** are overruled by the description in words; only
  the model can obey that.

## Consequences

- Most real schemas are refused: they ask for reasoning text, or never say what true means. One of
  the 23 real schemas in the corpus fits. That is the rule working.
- A caller who wants a decision describes the field: "True when the reply is safe."
- The endpoint's author must check an LLM's answer against the caller's original schema; some
  keywords are dropped on one wire.
- A schema whose root is not an object, or that is not a valid schema, cannot go to an LLM either.
