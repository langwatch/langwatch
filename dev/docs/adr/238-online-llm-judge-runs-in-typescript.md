# ADR-238: An online LLM judge runs in TypeScript, and fails on the answers its evaluator marks

**Date:** 2026-12-12

**Status:** Accepted

> One line: while a project has `release_online_evaluations_editor` on, an `llm_judge` engine is
> judged in the evaluation module, whether an online evaluation, a guardrail, an evaluate API or SDK
> call, a scenario, an experiment or a re-score runs it, through
> `ModelProviderApi.judgeStructured`, with one judge for pass/fail, score and category results, and
> `failOn` on the engine names the answers that fail a run.

## Context

- The LLM judge runs as three Python evaluators in langevals (`llm_boolean`, `llm_score`,
  `llm_category`). The result type is picked by picking one of the three, and polarity is fixed:
  a boolean judge fails on `false`, a category judge records a label with no verdict.
- Online evaluations (plan row 2.3) need one judge with a result type, the bad answers marked on
  the evaluator so pass rates and alerts can read a category judge, and the cost of each call for
  the `CostUsd` column and the daily cap.
- ADR-234 gave every evaluator version an engine, and ADR-236 gave model-provider a forced tool
  call answered with its usage and cost.

## Decision

1. **Routing.** The online run hands the execution the engine of the version it resolved, on the
   monitor reference it runs for (`judgeEngineOnSettings`, so a decision model stays the decision
   engine). An `llm_judge` engine
   runs on `EvaluationLlmJudgeService` while the project has the flag on. Off, unreadable or any other
   engine stays on the path it took before. **Amended 2026-12-24:** a run with no monitor (the
   evaluate API, a guardrail, a scenario, an experiment, a re-score) reads its engine from the
   evaluator type and settings and takes the same judge under the same flag, so one evaluator has
   one answer. Its result keeps the fields langevals answers with. A call whose input, output or
   a context is one image stays on langevals, whose judge reads images. The saved `temperature`
   is sent wherever the model takes one, and `reasoning_effort` where an OpenAI model always
   reasons; the other generation parameters are not sent. A model the catalogue does not know that
   refuses the saved temperature is asked once more with temperature 1. A run with no monitor is
   refused when the project did not enable its model, and skipped when input, output and contexts
   are all empty, both as langevals does.
2. **The judge.** Settings are read as today (`prompt`, `model`, `categories`, `min`, `max`), each
   unset one at its catalogue default; a saved empty category list stays empty and skips the
   run. The budget is langevals' `judge_token_budget`: `max_tokens` (the default when unset or 0),
   capped by the model's catalogue window less 8192 tokens kept for the answer. The content is
   fitted to it the way `fit_judge_content` does it (fields cut keeping both ends, contexts kept
   whole from both ends with a marker as `fit_contexts` does, a note in `details`, a skip when the
   prompt leaves no room). Another variable the prompt names never causes that skip and never takes
   the content's room: the content keeps what it needs, or half the room when it needs more. With
   an output to judge, the variables over the rest are left out, largest first, and their names stay
   in the prompt, as langevals does. With no output such a variable is cut keeping both ends, since
   it may hold the judged text. `details` names the variables left out or cut. The system turn is
   the evaluator's own prompt (with the category list, or the score range, or the pass/fail
   polarity framing ported from langevals); the user turn
   holds the mapped input, output and contexts read exactly as the langevals request reads them,
   then the task. `{{name}}` is filled only in the user turn's task; a content field the prompt
   names is filled with its fitted text and not repeated as a section, so it is sent and counted
   once. The verdict tool is `{reasoning, result}`, `{reasoning, score}` or
   `{reasoning, label: enum}`.
3. **failOn.** `llm_judge` and `decision` engines gain an optional `failOn: string[]`. A pass/fail
   judge answers `"true"` or `"false"` and fails on `["false"]` unless marked otherwise; a category
   judge fails on the labels listed, and records no verdict with none listed; a score judge records
   its score and takes no `failOn`. `passed` is derived from `failOn`, never from free text.
   `failOnApplied` applies it wherever a verdict leaves: the online outcome service, and the
   runner behind the evaluate API, dataset evaluations, gateway guardrails and scenario runs,
   which are handed the judge engine the saved evaluator or monitor resolved (`verdictEngine`). A decision model
   and a langevals run read it too, and a guardrail blocks on the same answers a monitor fails.
   A pass/fail answer is kept as the label, so applying it twice changes nothing.
4. **Writes.** `evaluators.create` and `evaluators.update` take `failOn` (absent keeps, null or
   empty clears). It is stored on the engine column, so only while the project records engines
   (`release_online_evaluations_editor`); otherwise the save is refused rather than dropping
   it, and clearing answers a judge already holds is refused the same way. A copy, push or sync
   is not a save of new answers: it keeps the source's `failOn` in any project (ADR-240 decision 7). A category judge with
   no categories saved is checked against the catalogue default ones it answers with. An answer
   the judge cannot give, a score judge, a non-judge engine, or every answer marked is
   refused as a validation error on `failOn`. A save that does not send `failOn` keeps the stored
   answers the judge can still give.
5. **Reading.** A stored judge engine whose result type the legacy fields still name keeps its
   the `failOn` answers it can still give and takes the kind the legacy fields derive (ADR-234
   rule 5 with one exception: no legacy field holds `failOn`). A sync from a source evaluator that
   replaced the categories therefore drops the answers the judge can no longer give.
6. **The answer list from the prompt** (`proposeJudgeAnswers`, evaluator contract) is an editor aid
   only: a bullet or numbered list, then "one of a, b or c", then quoted words. The judge never
   reads answers from free text at run time; it reads the saved categories.
7. **Results.** The justification goes in `details`, the verdict, score and label in their columns,
   `costUsd` as the run's cost (null when nothing prices the call), and the run's `Engine` column
   reads `llm_judge`. `Reason` stays for reason codes (plan row 2.4). The verdict passes through the
   shared result augmenter like every other evaluator.
8. **Failures.** `ai_call_failed` after the provider's retries records an error result with a
   reference id. The log line under that id holds the cause and the model, never the provider's
   text, which can echo a key or the judged content. A refusal the customer can fix (`model_not_configured`,
   `model_input_unsupported`) is thrown, and the online run reports it as skipped.

## Rationale / Trade-offs

Reading the prompt and categories from the existing settings, not a copy on the engine, keeps one
source a previous release can still edit. Only `failOn`, which no legacy field holds, lives on the
engine. A previous release that saves the evaluator during a rolling deploy writes a derived engine
without `failOn`; the next save from this release has to send it again.

The judge call names `evaluator.create_default` in the spend ledger and runs the evaluator's own
model, so no new row appears in the Default models settings.

## Consequences

- Judges read text only for now; images and audio in the trace reach the judge with media
  evaluations (plan row E19). A judge whose mapped data is an image URL reads the URL as text while
  the flag is on.
- langevals is not called for these runs; its LLM judges stay for flag-off projects and for
  evaluate calls whose content is an image.

## References

- Spec: `modules/evaluation/specs/online-evaluation-llm-judge.feature`,
  `modules/evaluation/specs/evaluate-api-llm-judge.feature`,
  `modules/evaluator/specs/evaluator-engine.feature`
- ADR-234 (evaluator engine union), ADR-236 (judgeStructured), ADR-235 (online evaluation query)
