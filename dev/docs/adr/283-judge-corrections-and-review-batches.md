# ADR-283: Corrections are annotations, examples live on the judge engine, reviews come in batches

**Date:** 2026-12-24

**Status:** Proposed

**Builds on:** [ADR-234](234-evaluator-engine-union.md) (the engine union on an evaluator),
[ADR-238](238-online-llm-judge-runs-in-typescript.md) (the LLM judge and its failing answers),
[ADR-240](240-decision-model-judge-asks-several-questions-with-a-reason-on-fail.md) (the decision model judge).

> One line: behind `release_online_evaluations_editor`, a person corrects an evaluation result with
> an annotation anchored to it, a chosen correction is copied onto the judge's engine as an example
> it reads before judging, and a review batch of up to 40 results gives the number "Agrees with
> your reviews: N of M".

## Context

A team cannot tell whether to trust a judge, and has no way to teach it. Annotations already hold
what people think of a trace, evaluator versions already record what a judge was, and the Results
page already reads each result. None of them connects a person's disagreement to the judge.

## Decision

1. **A correction is an annotation.** `Annotation` gains the anchor kind `evaluation`, whose
   `anchorId` is the evaluation id, and a nullable `correction` (`{ passed?, label?, score? }`, at
   least one, only on that anchor). One per person per result: a second save updates it. It is
   written through `AnnotationApi`, so the trace's annotation count and list include it.
2. **An example is a copy on the judge engine.** `llm_judge` and `decision` gain optional
   `examples`, at most 8: the correction's id, the judged variables (about 1,000 tokens for one
   example), the expected answer and the note. Adding or removing one appends an evaluator version,
   so a result names the version, and so the examples, it was judged with. Examples whose answer
   the judge can no longer give, a label it lost or a score outside its range, are dropped on save,
   like failing answers. A save, a push or a sync that keeps them is refused when the judge changed
   since it was read, and runs again. An example follows its correction: annotation records that
   the correction changed or is gone, and evaluation updates or removes the example, on every judge
   holding it, as one new version by the system, whoever changed it. A change made on the result
   or in a batch is followed before it is answered too, so the page lists what the judge holds. A
   change among the trace's annotations is followed by the worker, and its event has the Review tab
   read again. In Review an example changes at once. In an evaluator's editor it waits for Save,
   which sends the ones added and removed, so one added elsewhere in the meantime stays, and writes
   one version.
3. **The judge reads examples before the result.** The LLM judge gets each as a user turn and the
   answer it should have given; the decision model gets them as text after its instructions.
   Together they take at most a quarter of what the judge can read; the oldest are left out first.
4. **The text is read as the person who corrects.** Adding an example reads the stored inputs with
   that person's access. Text they may not read, tool calls included, or only a preview of,
   makes no example. The editor lists the corrections of its evaluator found in the project's 200
   newest, at most 30.
5. **A review batch is one row.** `EvaluationReviewBatch` holds up to 40 sampled results of the
   version it runs over the last 30 days (ids and the answer given, never trace text) and who
   reviewed each. An item a batch window judged twice is sampled at its latest result.
   `openMonitorId` is unique, so one batch is open per online evaluation. A review is one atomic
   JSON merge; an agreement never replaces another person's correction. The person who corrected,
   in the batch or before it, may agree instead: the opened result shows their correction, which
   is then deleted, its example with it. Where another person's correction stands, the opened
   result shows it in place of Agree, and keeping it is a review, counted as theirs. An agreement
   names the corrections the page showed, and is refused when the server finds others. A batch
   finishes at 20 reviews, or all of them in a smaller batch. An unreviewed result that no longer
   exists is not waited for and counts as neither; one that cannot be read now still is. The number
   shown is the last finished batch's that has reviews.
6. **Permissions.** Correcting and agreeing need `annotations:create` and `evaluations:view`.
   Adding or removing an example and starting or finishing a batch need `evaluations:update`.
   Changing or deleting a correction needs only the annotation permissions, and its example follows.
7. **The judge is checked once a UTC day.** An hourly clock on `evaluation_batch` sends one run per
   enabled online evaluation of arriving traces, spread over the day's first six hours. It counts
   the traces with a thumbs down in the last 30 days that the running version judged, the 500
   newest at most, and how many of those it failed. It calls no model. A thumbs check that cannot
   be read is tried again the next hour.
8. **A stronger model judges again only where a member switched it on**, with about what a day
   costs in view. Each day up to 20 of yesterday's results of the running version are judged with the
   project's default Judge model, else its Default model, where that costs more to read than the
   judge's own. Only the model changes. The answers live in `EvaluationAuditResult`, never in
   `evaluation_runs`, and record no event, so nothing a customer reads changes. The calls name the
   online evaluation, so they count toward its daily cap, which is asked before each one,
   as is the switch. Deleting
   a trace forever deletes its answers. One is kept only when trace confirms, before and after the
   save, that its trace is not deleted: a failed lookup keeps none. Checks and answers are kept for
   90 days. Left out are
   scores, conversations and batches, whose second answer cannot be compared with the first.

## Consequences

- The daily checks run early in the UTC day, so on an evaluation with a small daily cap judging
  again takes room that live traces would have used later that day.
- The cost in view is an estimate from the average length of the last week's results. Longer
  traces cost more, and only the daily cap or a budget holds a day to a number.
- A new default Judge model changes what judging again costs without asking the member again. The
  daily cap still holds.
- A release before this one does not know the table of answers. A trace deleted forever while it
  runs, after a rollback, leaves its answers there until the erasure is repeated with every trace,
  or for 90 days at most.
- A worker that stops between an answer and its save pays for that one call again.
- The calls write no cost row: they show in the gateway's spend, and not in the organization's
  monthly cost.
- An example is a copy of trace text. Erasing the trace does not erase it from the judge or from
  the versions that carried it; removing the example takes it off the latest version only.
  Everyone who can read the evaluator can read its examples, which the form says.
- Examples do not travel to a copy in another project. A push keeps the copy's own.
- An online evaluation held on a deploy label reads a new example only once the label moves. The
  Review tab lists the latest version's examples, which people change, and names the one that runs.
- A correction is checked against the version that judged the result; the example made from it is
  checked against the latest version, which takes it.
- A release before this one reads the `evaluation` anchor as a comment on the whole trace, and
  drops `examples` when it saves the judge. Its migration is additive.
- Every example makes each judge call longer, and so cost more, by at most a quarter of its input
  limit. The cost estimate adds the size of all of them, so it is never too low.
- A save's audit entry leaves the examples out: they quote traces.
