# ADR-240: A decision model judge asks several questions in one request, and a reason code on a fail

**Date:** 2026-12-13

**Status:** Accepted

> One line: an evaluator on a decision model can hold up to four extra questions and up to twelve
> reason codes on its `decision` engine. While a project has `release_online_evaluations_editor`
> on, an online evaluation asks them in the same Instant Evals request as the verdict question;
> the verdict question alone decides the verdict, the extra answers go to the details, and the
> reason answer is stored in `Reason` only when the run fails.

## Context

- A judge on a decision model (the `decision` engine, ADR-234) asks Instant Evals one question
  built from the evaluator's prompt and result type (ADR-174). The judge API already takes several
  questions about one text, and bills the text once per request.
- Online evaluations (plan row 2.4) want more than a verdict from each judged trace: a few
  related answers, and, when a run fails, which of a known list of reasons it failed for, so
  failures can be counted by reason. ADR-238 left the `Reason` result column for this.
- The decision engine already carries `failOn` (ADR-238), the one field no legacy setting holds.

## Decision

1. **Engine fields.** The `decision` engine gains two optional fields, written together as
   `decisionAsks` on `evaluators.create` and `evaluators.update` (absent keeps, null clears):
   - `questions`: at most 4, each `{ id, kind: boolean | score | category, instructions }` with a
     whole score range of 2 to 10 levels or 2 to 20 category options. The ids `judge` and `reason`
     are reserved and ids are unique.
   - `reasons`: `{ options: [{ name, description }] (1 to 12), askWhen: "fail" }`. `other` is
     always offered on top and may not be listed. A score judge never fails, so it takes none.
     They are refused as a validation error on `decisionAsks` on any other engine, and while the
     project records no engine (`release_online_evaluations_foundations` off), as `failOn` is.
2. **The verdict question** is the evaluator's own question, built from its prompt and result type
   as before. It alone decides `passed`, `score` and `label`, and `failOn` applies to it. There is
   no `verdictQuestionId`: the legacy alias (`langevals/llm_boolean` and the others) and every
   reader of the legacy fields keep meaning what the evaluator's prompt says.
3. **One request.** A monitor run whose resolved engine is `decision` with questions or reasons,
   in a project with the flag on, asks the verdict question, then its questions in order, then the
   reason question, in one `InstantEvalJudgeApi.judge` call. The text is fitted to the room every
   question leaves, and a run whose questions leave no room is skipped as
   `classifier_input_too_large`. The reason question is a category question over the reasons
   plus `other`,
   whose instructions quote the verdict question's prompt. Off, unreadable, a guardrail or
   evaluate API call with no monitor, or an engine with neither field asks the verdict question
   alone, as before.
4. **Answers.** Each extra question's answer is appended to `details` as one line
   (`tone: true, 80% confident`). The reason answer is carried on the run's result and recorded
   in `Reason` by the online outcome only when the run's final `passed` is false, after `failOn`
   decided it. A skipped or refused request records no extra lines and no reason.
5. **Kept verdicts.** A run that asks extra questions is never served from Instant Evals' kept
   monitor results (ADR-189): a kept verdict holds the verdict question's answer only, so a recall
   would lose the extra answers and the reason. Its verdict question's answer is still kept on a
   miss, like every monitor judgment.
6. **Moves between engines.** The questions and reasons stay on the engine while its model is a
   decision model. A save or a read whose legacy fields name another model gives the `llm_judge`
   engine without them, and a monitor whose settings override the model to a non-decision model
   runs without them.
7. **Copies.** Copying an evaluator to another project, pushing it to its copies and syncing a
   copy from its source write the source's engine as it reads, `failOn`, questions and reasons
   included, and every write that changes the engine appends a version snapshotting it. A target
   project that records no engine keeps an engine holding any of the three, so nothing is lost:
   `failOn` applies there as on the source, and the questions are asked once the project has
   `release_online_evaluations_editor` on. An engine holding none of them is written only where
   the project records engines.

## Rationale / Trade-offs

The classifier answers every question in one pass over the text, so asking the reason on every
run and reading it only on a fail costs a few question tokens, not a second request. A second
request after a fail would bill the text again and add latency to the failing runs, which are the
ones people read first.

Extra answers go to `details` rather than a new column. There is no fixed shape to give them, and
plan row 2.9 (results tab) can read them later from a stored structure if a chart needs them.

## Consequences

- The `Reason` column fills for failed runs of decision judges with reasons, on projects that
  record result columns (`release_online_evaluations_foundations`).
- A previous release that saves the evaluator during a rolling deploy writes a derived engine
  without the questions and reasons, as it does with `failOn`; the next save from this release
  has to send them again.
- The editor UI for questions and reasons, and an LLM judge asking a reason, are later work.
- A copy in a project that records no engine holds a stored engine, so a save there that clears
  its failing answers, questions or reasons is refused until the project records engines, as on
  any judge holding them.

## References

- Spec: `modules/evaluation/specs/online-evaluation-decision-questions.feature`
- ADR-174 (Instant Evals), ADR-189 (kept monitor verdicts), ADR-234 (engine union), ADR-238
  (online LLM judge, `failOn`)
