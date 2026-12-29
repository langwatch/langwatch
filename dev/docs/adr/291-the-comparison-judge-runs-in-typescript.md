# ADR-291: The Comparison judge runs in TypeScript

**Date:** 2026-12-27

**Status:** Accepted. Extends [ADR-238](./238-online-llm-judge-runs-in-typescript.md).

> One line: `langevals/select_best_compare` and the older `langevals/pairwise_compare` are judged by the evaluation module on the project's own model, and langevals is no longer asked.

## Context

- The Comparison evaluator asks a model which of two or more candidate answers is best. The experiments workbench, both SDKs, the evaluate API and online evaluations call it by id.
- It was one of the last evaluators that needed the langevals service.
- The Python judge labels the candidates "A", "B" and "C". "A" is also an English word, so it holds 200 lines of word lists to decide which letters of the explanation stand for a candidate, and some letters still reach the reader.

## Decision

1. **Same ids, same shape of result.** A `select_best_compare` winner scores 1 with its id as the label, a tie scores 0.5, and two checks that disagree leave the row skipped with both costs. A `pairwise_compare` run scores by decision 5, where such a disagreement is a tie. Callers send the same request and read the same fields. Decisions 4 to 6 say what differs.
2. **One service on `judgeStructured`.** `EvaluationComparisonService` makes one call, or two at the same time with the second in reversed order. Provider failures read like those of every other judge.
3. **Labels are "Candidate_1", "Candidate_2", "Candidate_3".** Each one in the explanation is replaced by the candidate's id with no word list. A short label such as "C1" is no option: the answers compared can hold "C1" themselves, as a cell, a chapter or a language level.
4. **An answer outside the labels is no verdict.** The Python judge counted it as a win for the first candidate.
5. **`pairwise_compare` is a comparison of two** wherever it is called from, as the evaluate API already did. It keeps its own defaults (the reference answer is used, `swap_and_confirm` decides the second check, the two candidates keep the order they were sent in) and a prompt somebody wrote, with both candidates in the places it names. A run by the pairwise id keeps its own score: 0 for the first candidate, 1 for the second, 0.5 for a tie or two checks that disagree. The evaluate API reports a pairwise call as `select_best_compare`, as before.
6. **The judge gets the saved temperature, also when it is 0.** A model that takes no temperature is sent none. The saved reasoning effort reaches only the OpenAI models that always reason, such as `gpt-5-mini`, as for every other LLM judge. Other OpenAI models run with reasoning off, and other providers are sent no effort. `max_tokens`, `top_p`, `seed` and the two penalties are not sent: `judgeStructured` takes none of them, for this judge or any other.

## Consequences

- A self-hosted install needs the NLP service for comparisons, as every judge call goes through its model proxy.
- The shuffle of `select_best_compare` gives a row another order than Python's did. It is still the same order every time for one row.
- A result no longer says that the order alone changed a verdict. It says that order or chance can.
- The four default prompts stay equal to the Python ones until langevals is deleted, and a test compares them.

## Alternatives

- **Make it an LLM category judge.** Its categories would be the row's candidates, which change on every row, and the second check in reversed order has no place there.

## References

- [`specs/experiments/comparison.feature`](../../../specs/experiments/comparison.feature)
