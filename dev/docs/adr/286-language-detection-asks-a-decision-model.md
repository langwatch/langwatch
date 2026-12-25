# ADR-286: Language detection asks a decision model

**Date:** 2026-12-25

**Status:** Accepted. Supersedes [ADR-281](./281-language-detection-runs-in-nlpgo.md) and amends decision 2 of [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md).

> One line: `lingua/language_detection` keeps its id, inputs and settings, and asks the question of the "Replies in the right language" template instead of running a language detector.

## Context

- A detector names the language of each text and compares the two names. It cannot read that a person asked for a translation, that a sentence is a quote or that one line of a reply changed language.
- On 109 labelled exchanges the detector skipped 52 and got 22 of the other 57 wrong. The template question got 3 of the 109 wrong.
- ADR-281 compared both on single texts, 297 of them held out. There the detector got 5 wrong and a question 10. Naming the language of one text is not what the check is used for, so the exchanges decide.
- The detector brought a vendored Go library with its language models, a route in nlpgo, a Python package and a Lambda function.

## Decision

1. **One question.** With no expected language, the evaluator asks the template's question. True means the wrong language, so the run passes on false.
2. **An expected language is named in the question.** With `output_matches_language` only the output is read. With `input_matches_output` the input and the output both have to be in it, as before.
3. **What the settings no longer do.** `min_words` and `threshold` are accepted and ignored: a question reads short texts, and the model gives one answer with its confidence in the details.
4. **The result.** `passed`, a `score` of 1 or 0, the details and the cost. There is no `label`, because the question does not name a language.
5. **Which model answers.** LangWatch Instant. Where it is not set up, is switched off for the organization or its allowance is used, the project's first own decision model, in the order the editor lists them. With neither, the result is an error that says what to set up.
6. **Never a silent pass.** The evaluate API answers a language guardrail that was not judged with `passed: false`, as it does for PII detection.
7. **It is paid like any other Instant question.** The free allowance first, then the customer's paid usage. An online evaluation with this check counts toward its daily cap and the budgets.
8. **The upgrade's move turns a saved check into the template's evaluator.** The step `evaluator:move-to-engines` writes one new version: `langevals/llm_boolean` on the `decision` engine with the same question, failing on true. It names LangWatch Instant on the hosted product, and on a self-hosted install the project's first own decision model when it has one.
9. **The detector is removed**: the vendored lingua-go, the nlpgo route, the langevals package, its Lambda image and `LANGWATCH_ENABLE_LINGUA`.

## Consequences

- A check that cost nothing now costs what one question costs, and needs LangWatch Instant or a decision model.
- A chart grouped by this check's label counts new results under "unknown", and an automation or a filter on a label matches no new result. Pass, fail and score read as before.
- A moved check used as a guardrail behaves like any other judge guardrail when its model does not answer. Decision 6 holds for calls that name `lingua/language_detection`.
- The move writes the same engine shape as the other judges it moves, with "fails on true" on it. A release that reads failing answers from the engine reports the same verdict, whether or not the online evaluations editor is on.
- The deployment that lists the `langwatch-eval-lingua` image has to drop it before the first langevals release without it.

## Alternatives

- **Keep the detector for saved checks.** Two answers to one question in the product, and a library, a route and an image to keep for it.
- **Ask the model to name each language, to keep the label.** Two questions, and the comparison has the same faults as the detector's.

## References

- [`modules/evaluation/specs/language-detection.feature`](../../../modules/evaluation/specs/language-detection.feature)
- [`modules/evaluator/specs/evaluator-move-to-engines.feature`](../../../modules/evaluator/specs/evaluator-move-to-engines.feature)
