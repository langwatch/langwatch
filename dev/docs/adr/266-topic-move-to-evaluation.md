# ADR-266: Projects on the daily topic clustering move to a topic clustering online evaluation

**Date:** 2026-12-19

**Status:** Proposed

**Builds on:** [ADR-051](051-event-sourced-topic-clustering.md) (the daily topic clustering),
[ADR-241](241-online-evaluation-daily-cap.md) (the daily cap),
[ADR-261](261-online-evaluation-batch-level.md) (the batch level),
[ADR-262](262-online-evaluation-topic-clustering.md) (the topic clustering engine).

> One line: the tenant step `topic:move-daily-to-evaluation` gives each project whose traces got a
> topic in the last 30 days an enabled, daily, batch-level topic clustering online evaluation, marks it as the project's
> default topic evaluation, carries the top-level topic names over and writes the last 30 days of
> topic labels as backfill results. Once a project's evaluation exists, its live results land in
> the topic read model the readers already use (the `Topic` table and `TopicId`), and the daily
> clustering writes nothing more for that project (decision 10).

## Context

ADR-262 made topic clustering an online evaluation engine beside the daily clustering. Plan row
5.5 moves every project on the daily clustering to that engine, so the readers (explorer facet,
filters, list column, analytics, LWQL, automations) can switch to evaluation results, and the
daily clustering and langevals can be removed later (row 9.3).

## Decision

1. **Two releases.** The first release added the step, the default mark, the seeded topics and
   the backfill. The second switches the readers and stops the daily clustering (decision 10).
   Between the two, a moved project ran both.
2. **A tenant step per project.** Candidates are projects with any `Topic` row, and only one
   whose topics are in use moves (decision 11). The step runs only when the project's organization has `release_online_evaluations_editor` on; otherwise the
   project is held (`person`) and the hourly passes move it once the flag turns on. An unreadable
   flag holds it as `pending`. Cloud and self-hosted both run it automatically from the second
   release. The flag is on by default, so every project with topics in use moves after the upgrade; one
   whose flag an operator turned off stays held, on the daily clustering. So does every project of
   an install with no NLP service configured (`nlp_service_not_configured`): the daily clustering
   runs on langevals, while the evaluation's embeddings and names go through the NLP service.
3. **Through the owners' APIs.** The evaluator (`langwatch/topic_clustering`, slug
   `topics-from-daily-clustering`) is created through `EvaluatorApi` as the `system` caller, which
   the plan's custom-evaluator cap does not count against. The evaluation is created through
   `MonitorApi`: batch level, enabled, scheduled daily at the project's old clustering minute
   (UTC). It reads one item per conversation from `conversations` when traces of the last 30 days
   (removed ones left out) carry `gen_ai.conversation.id`, else one item per trace with its input.
   That choice is made once, when the evaluation is created, over traces dated before that moment,
   so a trace with a skewed future date cannot pick it. A re-run adopts an evaluation only under
   the move's derived id (decision 5) or one its saved row already marks created; a fitting
   evaluation under another id does not stop the create. The cap counts neither this evaluator
   nor any other system one (`SYSTEM_EVALUATOR_SLUGS` in the evaluator contract), so members keep
   their allowance.
4. **The cap.** Twice the most the daily clustering spent in one UTC day over the last 90 days,
   rounded up to the cent, at least 1 USD.
5. **The default mark and progress.** A topic-owned Postgres table `TopicDefaultEvaluation` keeps
   one row per project: the evaluator, the evaluation, the backfill cursor and when the move
   finished. A tenant step has no checkpoint inside a tenant, so the row is that checkpoint.
   The framework's tenant claim is checked only between steps, so after a lease expiry two passes
   can move one project at once. One rule covers it. Every write to the row (its evaluation, the
   backfill window and position, finishing the move) lands only on the `version` this pass last
   read, and bumps it. A refused pass reloads the row and adopts what is saved: the evaluation,
   the window and the position.

   The row fences only writes to itself, so the objects the move creates outside it are made
   idempotent by construction. The evaluator and the online evaluation carry KSUIDs derived from
   the project (`topicMoveObjectId`: a fixed second and a hash of the project), so every pass, a
   stale one included, targets the same two objects. The evaluator is found by its system slug
   or created under its derived id; two creates collide on that id, the second adopts the first,
   and no second evaluator under a generated slug ever counts against the evaluator cap. The
   online evaluation is created through `MonitorApi.create` (which takes a module caller's id)
   only while the row is not marked created (`monitorCreated`), right after the pass reads the
   row again and finds the version it read; a pass behind the row creates nothing. Once marked,
   no pass creates it again, so a member's delete sticks and the move never deletes anything.
   A per-project lock with fencing was weighed and not taken: the step framework holds no lock
   inside a tenant, and the derived ids close the class without one. No route takes a caller's
   id: the evaluator create and copy inputs drop a sent id and generate one, and the online
   evaluation routes take none, so a member of another project cannot take a derived id first.
   An evaluator created before this release, when the evaluator inputs still took a caller's id,
   may already hold one. So the evaluator id is a walk: `topicMoveObjectId` with index 0 to 4.
   On each index the move adopts this project's evaluator under the system slug, creates its
   evaluator when the id is free, and goes to the next index when the store refuses the create as
   `evaluator_id_taken` and no such evaluator of this project holds it. Any other refusal fails
   the pass. Every pass walks the same ids and first looks the evaluator up by its slug, so every
   pass lands on the same id; when all five are taken the move finishes with
   `evaluator_id_taken` and creates nothing. The online evaluation takes the index its evaluator got and needs no walk of its own: no monitor
   create, before or after this release, takes a caller's id.
   A member who archives the evaluator after the row is written but before the online evaluation
   exists makes its create refuse the evaluator (`evaluator_not_found`) on every pass, so the move
   finishes there with `evaluator_archived`, no evaluation and no default.

   Accepted, each needing a lease expiry and a member's edit within the same moment: a member
   who deletes the evaluation between that re-read and the insert of a pass behind sees it
   created again under the same id, with any history still queued for that id; and a member who
   archives the evaluator between its create and the row's first write sends the next pass to the
   next derived id, where it creates a new evaluator under a generated slug, since the archived
   one keeps the system slug.
   `TopicApi.findDefaultEvaluations` answers it for the readers, and answers nothing once a member
   deleted the evaluation or changed it in place into another kind (check type, level or
   evaluator), checked again before seeding and before each backfill page. Such a move finishes
   without further results.

6. **Topic names carry over.** The top-level `Topic` rows seed the evaluation's `EvaluationTopic`
   set (name, centroid, p95 distance, embeddings model), only while it keeps none, as one write
   under the per-evaluation lock every topic-set write takes, so a first window saving its topics
   at the same time is never overwritten. Subtopics stay
   in the old tree. Topics embedded with a model the project no longer uses keep their names: the
   first window re-embeds the names with the project's model and starts their centroids there,
   as ADR-262 decision 5 does on any model change.
7. **Backfill.** The last 30 days of traces with a `TopicId` become results of the evaluation with
   origin `backfill`, labelled by their top-level topic's name, carrying the conversation id. A
   result is dated at its trace: the run is scheduled, started and completed at the trace's time,
   as the online run would have been, so the results chart spreads the history over the window.
   A trace whose topic is gone gets none. The first live window's start is one value, chosen once:
   one day before the last daily slot at or before the evaluation's creation. The move stores it
   on the online evaluation (`Monitor.batchStartsAt`) when it creates it, and the backfill window
   saved with the created mark is the 30 days before that same value. The batch clock owes the
   time from that start no window covers: all of it before any window ran, the time before the
   earliest recorded window when that starts later, and the earliest window again when stale
   cleanup failed it as taking longer than an hour (a crash after the claim). It catches up owed
   time within its normal limit and stretches the oldest window it keeps back to the start, so a
   late first run, a worker that was down, a crash or a schedule a member changed before the first
   run leaves no gap. An owed window recorded as `crashed` is claimed again in place, as is one an
   earlier release stored as failed with the stale reason; any other failed window stays failed.
   That window is owed by its recorded start and end, never rebuilt from the schedule, so a slot
   a member moved before the retry still reclaims it under its own key; owed time before a later
   earliest window likewise ends at that window's start, whatever the slots.
   After the owed time, the clock goes on from the last window, and no window starts before the
   first window start, rolling windows included. When a member moves the hour, the next window
   starts where the last one ended, so no trace is read twice; a window that names its days
   (`windowDays`) keeps its whole length. Waiting to save the backfill window
   until the first live window ran was weighed and not taken: it needs a new read of evaluation's
   windows from topic and holds the history on that run; one stored value closes the gap with
   neither. Windows and the backfill are half-open on trace time, so a trace on the boundary is
   read once. At conversation level the history is still per trace and the live result per
   conversation, so a conversation crossing the boundary has both. Pages of 500, newest first; the
   cursor is saved after each page, so a resumed pass reads the window it started with.
   The move finishes once every result is accepted by the queue; evaluation's report jobs carry
   their own retries. A result's id is a hash of the evaluation and the trace, so a page
   sent twice records each result once.
   An installation sends at most 1,500 results a minute, whatever the number of projects and
   workers (`TOPIC_MOVE_RESULTS_PER_MINUTE`): each page first claims one shared Redis key, which
   expires after the time its results take at that rate. Passes do overlap: every worker runs one
   after it starts, and the hourly wake can reach a second worker while a long pass runs. The
   runner already holds a pass while more than 5,000 of its own jobs wait, but that bounds the
   depth, not the rate, and those jobs run ahead of the backlog. A result costs about 9 queue
   jobs and 4 ClickHouse rows (event, run, analytics row, rollup), so the history adds about 225
   jobs a second and 6,000 rows a minute. A pass sends for 5 minutes
   (`TOPIC_MOVE_HISTORY_MS_PER_PASS`), all projects together, then each project keeps its position
   and waits (`pending`), because one pass walks the projects before the steps of every user and a
   long history would hold those for hours. A project left waiting starts the next pass about a
   minute later, so the pass that sends also claims a second Redis key for an hour
   (`TOPIC_MOVE_HISTORY_ROUND_SECONDS`): the passes in between, on any worker, send no history.
   That is about 7,500 results an hour, so a million labelled traces take 5 to 6 days.
   The history is best effort over the assignments that exist when a page is read: the daily
   clustering keeps writing until the release that removes it, and a trace labelled after the
   scan gets its result from the evaluation's own daily run instead.
   A pass creates and seeds the evaluation and leaves its history for the next one
   (`history_waits`), so no long history holds back another project's evaluation. The runner starts
   that next pass at once, since the project advanced. Both are behind the same
   `release_online_evaluations_editor` flag: there is no second switch. A project an earlier pass
   left created and seeded but without history (cut short, or held by a release that still had a
   separate backfill flag) gets it on its next pass from the saved window; a finished move is
   never backfilled again.
8. **Backfill results are history.** Nothing reacts to them: no dependent evaluation, no
   automation or label change, no billing meter row, no digest, no nurturing signal or evaluation
   day. The trace outcome projection still folds them, since it only stores.
9. **Guards ship one release before the writes on LangWatch Cloud.** The release that adds the
   guards in rule 8 may roll back to the release before it, which has no guards. On LangWatch
   Cloud the guards were serving before the first backfill result was written, so the editor flag
   alone gates the writes. A self-hosted install gets the guards and the writes in one release,
   so the step sets `needsOldWritersGone`: it runs only once every live process ships it, and no
   older worker meets a backfill result during the upgrade. The backfill calls no model, so it costs
   nothing on any install; it only reports topics the daily clustering already assigned.

10. **The readers switch by projection, not by rewrite.** Every topic reader (the topics page, the
    trace filters, facet and list column, analytics group-by, exports, health, LWQL's `topics`
    view and `TopicId` column) reads `trace_summaries.TopicId` and names it from the `Topic` table.
    So instead of teaching each reader the evaluation's results, the topic module lands those
    results in that same read model, through one peer subscriber on evaluation's REPORTED event:
    - It acts only on a `processed` result of the project's default topic evaluation (the row's
      `monitorId`, marked created) whose evaluator type is topic clustering, with a trace and a
      label other than "Other". Backfill results are skipped: their traces already carry the topic
      they were made from.
    - The label's topic id is the daily clustering's top-level topic of the same name (ignoring
      case and spacing) when there is one, so a carried-over topic keeps its id and saved filters,
      charts and history stay continuous. Otherwise it is a KSUID derived from the project, the
      evaluation and the normalised name, the same on every worker. A new id is merged into the
      project's topic model (`topics_recorded`, mode `merge`, source `clustering`, after the
      pre-ownership seed) with the evaluation's centroid, p95 and embeddings model. A label the
      evaluation no longer keeps (a later window replaced it) has no centroid, so it is neither
      recorded nor assigned: a `Topic` row never carries an empty centroid.
    - The subscriber reads the project's move row and topics once per project per minute, in
      process, so a burst of results costs one read instead of one per result.
    - Trace gets a new operation, `TraceApi.assignEvaluationTopic`. It looks up the trace's
      OccurredAt near the report (the anchor read the evaluation outcomes use) and sends the
      existing `assignTopic` command at it, with an empty subtopic: the evaluation keeps no
      subtopics, and a null would keep the old one. A trace not stored within reach is skipped.
    - At conversation level the result sits on the conversation's end trace, so the topic lands
      there only; the conversation's earlier traces keep what the daily clustering gave them.
    - The daily clustering stops per project at the same moment: while the row marks the
      evaluation created and that evaluation still exists, enabled, as the move's kind, its run
      intent and the manual clustering task run no page and record no run event. A member who
      deletes or disables the evaluation brings the daily clustering back at its next slot, and so
      does turning the organization's editor flag off, which stops the evaluation's windows, so
      topics never stop silently. An unreadable flag changes nothing. Each page and each
      window asks first, so only one of the two starts work. Once enabled or on again, the
      evaluation catches up the windows it missed (ADR-261), at most seven: those traces are
      clustered a second time and take its topic. A project not moved yet (its organization's
      flag off, or no topics) keeps the daily clustering and its readers read it as before.
    - **Run topic clustering** on such a project starts nothing. It answers
      `topics_from_evaluation` with the evaluation's id, and the settings page shows that the
      topics come from the evaluation, with a link to it, in place of the manual run card.

    Rewriting every reader against `evaluation_runs` was weighed and not taken: about a dozen
    readers across trace, analytics, automation, evaluation preconditions and LWQL, each needing
    a fallback to `TopicId` for history before the switch, and a previous release that could not
    read any of it. The projection keeps one owned path and leaves every reader unchanged.

11. **Only a project whose topics are in use gets an evaluation.** `Topic` rows never expire, so a
    row alone says a project was clustered once, perhaps a year ago. The first release moved on that
    alone and gave an evaluation to projects with no traces, no topics or no working model. Now a
    project moves only when a trace of the last 30 days has a topic (`readTopicPresence`),
    which only a clustering run that succeeded writes. The check comes before the flag and the
    NLP service, so a project with nothing to move is never reported as waiting on a person.
    - With no such trace the step creates nothing and settles the project as `migrated` with
      `no_recent_topics` (`migratedIsSteady`), which each hourly pass reads again. Its daily
      clustering stays exactly as it was: with too few traces a run ends without an error, and once
      traces come it gives them topics, after which the next pass moves the project.
    - The read runs each hour for each project not moved, so it never groups the project's traces. It
      takes the first 100 traces with a topic in some version and checks only those at their latest
      one; all 100 cleared is the one case that reads the rest. A project with 1,000,000 traces and
      no topic costs 8.6 MiB read and 4 MiB of memory, against 63 MiB and 153 MiB for the paged read.
    - When the read fails the project waits (`pending`, `recent_topics_unreadable`).
    - A project whose evaluation exists already is not asked again: its move finishes.
    - The release that removes the daily clustering (langwatch/langwatch#11370) ends this road for a
      project with no topics in use. It has nothing to lose then, and a member adds **Topics** from
      the templates.

12. **Evaluations made for projects that never used topics are removed.** The tenant step
    `topic:remove-unused-topic-evaluations` walks the projects with a `TopicDefaultEvaluation` row.
    It removes an evaluation only when all of this holds, read in the same pass:
    - the project has traces of the last 30 days, and none has a topic;
    - no trace since 32 days before the evaluation was created has a topic, and it is sure that none
      was deleted: the project's trace retention, which its results share, reaches back that far, and
      a trace from before it is still there. The second part shows a shorter retention in between;
    - the daily clustering has no cost row and no run that processed traces since then. Retention
      does not delete either, so they answer for a trace written under a shorter retention that
      was raised again later;
    - the evaluation has no labelled or scored result, and the row's history cursor, which a
      history longer than one page saves, names no sent result. Errors and skips are not results;
    - the online evaluation still is the move's, is marked `systemCreated`, names no member, is
      enabled, and was not written more than a second after it was created. Any write counts, so one
      that paused itself after errors stays too: its row cannot tell that from a member switching it
      on first;
    - its evaluator has only versions the system wrote, no label, and runs in no other online
      evaluation;
    - no automation, active or paused, follows it, as deleting the online evaluation deletes the
      automations that follow it, and none names it in its filters or query: its id, its evaluator's
      id, or the word `Topics` in any case. An automation on something else named Topics keeps it
      too. No other online evaluation, enabled or not, reads its results, as it would never run
      again.

    The step holds a project as the move does (decision 2): `person` while
    `release_online_evaluations_editor` is off for it, `pending` while the flag cannot be read.
    Nothing is read or removed then, also after a pass that stopped halfway, and the hourly passes go
    on once the flag is on.

    Anything else ends the project as kept, with the reason. A failed read of topics, retention,
    results or automations leaves it waiting. A member's own Topics evaluation is never read, as the
    step starts from the move's row.

    The row is the checkpoint. The step marks it `removing` on the version it read, deletes the
    online evaluation, drops its `EvaluationTopic` rows, archives the evaluator and marks the row
    `removed`; a pass that stopped anywhere goes on from the mark, and the move leaves a row marked
    `removing` alone. While the online evaluation is still there, that pass checks all of
    the above again: one a member changed or follows since the mark stays and gets its row back. A
    changed evaluator is not archived. From the first mark the project has no default topic
    evaluation, so its daily clustering runs again at its next slot. The marks live in
    `backfillAfter`, which holds no history position then, so no column is added.

    A `removed` project stays settled and is read again each hour. Once its traces get topics, the
    step hands it to the move, which gives the row a new evaluator and online evaluation. Both take
    the next index of the derived ids (decision 5), so no window, topic or result of the removed one
    is read as the new one's. The archived evaluator keeps the system slug, so the new one gets a
    generated slug and counts against the plan's custom-evaluator cap. A pass that finds
    that one under a derived id, with the move's name and type and only versions the system wrote,
    goes on with it. A pass whose save of the new ids is refused while the row is still marked
    creates no online evaluation, as the row names the archived evaluator; the next pass goes on.

    Accepted: a daily clustering older than the 50 runs its history keeps, on a model without a
    price, whose traces were deleted by a retention raised again since, reads as never used.
    Also a member's edit in the moment between the checks and the delete is lost with an
    evaluation that never gave a result. Results on archived traces are not read, as every read of
    results and topics leaves those traces out: an evaluation whose only results are on them is
    removed, and restoring the traces does not bring it back. A dashboard graph that names the
    evaluation does not keep it, as it never showed a result. The proof also keeps evaluations
    nothing ever used: with retention of 32 days or less, in a project whose first trace is younger
    than the evaluation's history, or once the evaluation is older than retention less 32 days (17
    days at the default 49).

## Rollback

A release without decision 11 moves the projects this one left alone, and one without decision 12
reads a `removed` row as an unfinished move; the next upgrade cleans both up again.

The previous release keeps serving. It ignores `TopicDefaultEvaluation`. The evaluator's engine is
the `specialised` kind it already parses, and the evaluation is a batch-level monitor it already
lists. The report command's new `conversationId` is dropped by an older worker's parse, and the
event already carried `conversationId`. The previous release ignores `Monitor.systemCreated` and
drops `systemCreated` from batch items and reported results, so after a rollback the move's live
results are billed like any online result. It ignores `Monitor.batchStartsAt`, so an evaluation
whose first window has not run when it rolls back starts at the latest closed window instead. When
this release is upgraded to again, the clock sees the earliest recorded window starting after
`batchStartsAt` and catches up that gap from it, within its normal limit (rule 7). The previous
release does not know `origin: backfill` is
history, so it must never meet one: on LangWatch Cloud backfill results were first written after
a release with the guards served everywhere, so a rollback lands on a release that has the
guards. A self-hosted operator who rolls back past the guards release after the move started
may see report jobs still queued at the rollback handled as ordinary results; results
already handled stay history.

After the second release ran, the previous release (the first) sees the same read model: every
topic the evaluation added is a `Topic` row, every labelled trace a `TopicId` it can name, and the
`topics_recorded` merges and `topic_assigned` events use shapes and enum values it already parses.
Nothing is dropped or rewritten: `Topic` rows the daily clustering wrote stay, traces the
evaluation does not label keep their topic and subtopic, and only traces it labels get a new
`TopicId` with an empty subtopic. Its first window starts at `batchStartsAt`, which can fall shortly
before the switch, so a few traces labelled just before it are relabelled. The previous release has no peer subscriber, so results reported
while it serves are not projected, and its daily clustering resumes for moved projects, clustering
over a model that now also holds the evaluation's topics. Every topic the evaluation added carries
its centroid, so the previous release's incremental clustering can use it.

## Consequences

- Between this release and the next, a moved project pays for both clusterings; the cap bounds
  the new one.
- The move's results are not billed. The online evaluation the move creates is marked
  `systemCreated` on its `Monitor` row, which no route can set; its batch items and reported
  results carry the mark, and the billing meter skips them as it skips backfill results. Only the
  evaluation the move creates is marked: a topic clustering evaluation a member creates bills like
  any other. A member's edit that changes what it runs (check type, evaluator, query, filters,
  level or schedule) clears the mark in the same write, so a repurposed evaluation bills from then
  on; renaming, pausing, enabling or a new daily cap keeps it. A batch item carries the mark only
  while the evaluator it runs, at its resolved version, is still topic clustering, so an edit of
  the evaluator itself into another engine bills too. The marked results still reach alerts, automations and dependent evaluations.
- Old centroids were embedded from trace input text. Conversation-level items embed the whole
  transcript, so carried-over topics may match fewer conversations at first and new topics appear.
- Nothing is deleted. `Topic`, `TopicId` and the daily clustering code remain until row 9.3.
- Each topic result costs one Postgres read of the move's row and the project's topics and one
  ClickHouse anchor read; a window holds at most 5,000 results a day per project.
- A Data privacy rule stops neither the move nor the moved evaluation. The daily clustering read
  each trace's input without asking the policy, and topic names are read by the same members
  before and after. LangWatch's own statement is saved as the system; the same text saved by a
  member is judged by the project's rules. Where a rule on input or output refuses the saved
  statement in the run, each window reads the fixed one-item-per-trace statement as the system:
  inputs only, never a transcript, output or tool call. A rule on tool calls alone refuses no
  background run, so topics stay per conversation. An item's inputs are read again with the
  statement its window used; one a rule withholds gives a dataset row no variables. Results, inputs and previews keep following each
  reader's own access, and an evaluation a member repurposed is judged as theirs.
