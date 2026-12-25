# ADR-286: Language detection becomes a judge

**Date:** 2026-12-25

**Status:** Accepted. Supersedes [ADR-281](./281-language-detection-runs-in-nlpgo.md) and amends decision 2 of [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md).

> One line: `lingua/language_detection` is no longer an evaluator. One table says which judge an old id means, the upgrade writes that judge for saved ones, and a call by the old id runs it.

## Context

- A detector names the language of each text and compares the two names. It cannot read that a person asked for a translation, that a sentence is a quote or that one line of a reply changed language.
- On 109 labelled exchanges the detector skipped 52 and got 22 of the other 57 wrong. The template question got 3 of the 109 wrong.
- ADR-281 compared both on single texts, 297 of them held out. There the detector got 5 wrong and a question 10. Naming the language of one text is not what the check is used for, so the exchanges decide.
- The detector brought a vendored Go library with its language models, a route in nlpgo, a Python package and a Lambda function.

## Decision

1. **Out of the catalogue.** The pickers, the studio, the API reference, the CLI, MCP and Langy no longer list `lingua/language_detection`, and a new saved evaluator cannot name it. New checks use the "Replies in the right language" template, whose model and prompt can be read and edited.
2. **One table: old id and settings to judge.** `RETIRED_EVALUATORS` in the evaluator contract holds, per retired id, the judge's type, its engine with the failing answers, and the question its settings ask. It also keeps the old name and fields, so a row or a result that still names the id can be read. Language detection is its first row.
3. **The upgrade and a call read the same row.** The step `evaluator:move-to-engines` writes the judge as one new version of a saved evaluator. A call by the old id through the API, an SDK, an experiment, a workflow or a guardrail runs it on the normal judge path. The details start with the judge and the model that ran.
4. **The question.** With no expected language it is the template's. With `output_matches_language` it names the language and reads the output only. With `input_matches_output` the input and the output both have to be in it. True means the wrong language, so the run passes on false. `min_words` and `threshold` are accepted and ignored.
5. **The model.** LangWatch Instant on the hosted product. On a self-hosted install the project's first own decision model, or LangWatch Instant when there is none. With no model that can answer, or with the allowance used, the result is an error that says what to do. No other model is tried.
6. **The result is the judge's.** `passed`, a `score` of 1 or 0, the answer `true` or `false` as the `label`, the details and the cost.
7. **Never a silent pass.** The evaluate API answers a guardrail call by the old id that was not judged with `passed: false`, as it does for PII detection.
8. **It is paid like any other question.** The free allowance first, then the customer's paid usage. An online evaluation with this check counts toward its daily cap and the budgets.
9. **The detector is removed**: the vendored lingua-go, the nlpgo route, the langevals package, its Lambda image and `LANGWATCH_ENABLE_LINGUA`.

## Consequences

- A check that cost nothing now costs what one question costs, and needs LangWatch Instant or a decision model.
- A chart grouped by this check's label shows `true` and `false` next to the old language codes. An automation or a filter on a language code matches no new result. Pass, fail and score read as before.
- A moved check used as a guardrail behaves like any other judge guardrail when its model does not answer ([ADR-282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md) says when that fails closed). Decision 7 holds for calls that name the old id.
- The next retired evaluator is one more row, with its question and a test over labelled cases.
- The deployment that lists the `langwatch-eval-lingua` image has to drop it before the first langevals release without it.

## Alternatives

- **Keep the id in the catalogue and answer it with a decision model.** The name would say a detector while a model answers, and the question would not be visible.
- **Refuse the old id.** Every caller would have to change code for a check that has one clear equivalent.
- **Keep the detector for saved checks.** Two answers to one question in the product, and a library, a route and an image to keep for it.

## References

- [`modules/evaluator/specs/retired-evaluators.feature`](../../../modules/evaluator/specs/retired-evaluators.feature)
- [`modules/evaluator/specs/evaluator-move-to-engines.feature`](../../../modules/evaluator/specs/evaluator-move-to-engines.feature)
