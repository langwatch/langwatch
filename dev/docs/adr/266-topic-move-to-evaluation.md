# ADR-266: Projects on the daily topic clustering move to a topic clustering online evaluation

**Date:** 2026-12-19

**Status:** Proposed

**Builds on:** [ADR-051](051-event-sourced-topic-clustering.md) (the daily topic clustering),
[ADR-241](241-online-evaluation-daily-cap.md) (the daily cap),
[ADR-261](261-online-evaluation-batch-level.md) (the batch level),
[ADR-262](262-online-evaluation-topic-clustering.md) (the topic clustering engine).

> One line: the tenant step `topic:move-daily-to-evaluation` gives each project with topics an
> enabled, daily, batch-level topic clustering online evaluation, marks it as the project's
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
2. **A tenant step per project.** Candidates are projects with any `Topic` row. The step runs
   only when the project's organization has `release_online_evaluations_editor` on; otherwise the
   project is held (`person`) and the hourly passes move it once the flag turns on. An unreadable
   flag holds it as `pending`. Cloud and self-hosted both run it automatically from the second
   release. The flag is on by default, so every project with topics moves after the upgrade; one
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
   `evaluator_id_taken` and creates nothing. The online evaluation id needs no walk: no monitor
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
      deletes or disables the evaluation brings the daily clustering back at its next slot, so
      topics never stop silently. A project not moved yet (its organization's flag off, or no
      topics) keeps the daily clustering and its readers read it as before.
    - **Run topic clustering** on such a project starts nothing. It answers
      `topics_from_evaluation` with the evaluation's id, and the settings page shows that the
      topics come from the evaluation, with a link to it, in place of the manual run card.

    Rewriting every reader against `evaluation_runs` was weighed and not taken: about a dozen
    readers across trace, analytics, automation, evaluation preconditions and LWQL, each needing
    a fallback to `TopicId` for history before the switch, and a previous release that could not
    read any of it. The projection keeps one owned path and leaves every reader unchanged.

11. **The daily clustering is gone.** The run, its schedule, the manual trigger, the clustering task
    and the clustering calls to langevals are removed. This amends decision 10: a deleted or paused
    evaluation leaves the project without new topics, and nothing brings the daily run back.
    - **What an earlier release left drains.** A stored daily schedule ends at its next wake, a queued
      clustering page is accepted without a run, and the pipeline's removed commands and trace
      subscribers are acknowledged. The events stay readable: the topic model, the run status and the
      run history are still projected from them, and the settings page lists the earlier runs. A
      rollback is safe: the previous release schedules a project again on its next trace.
    - **A member's own evaluation becomes the project's.** A project whose default evaluation is
      missing, deleted or paused takes its topics from the next enabled topic clustering evaluation
      that reports a result (`TopicDefaultEvaluation` then names it). It never happens to a project
      that still waits for its move, so the move is not pre-empted, and never while the default
      evaluation is enabled.
    - **A project without topics gets none by itself.** The settings page and the topics widgets
      offer the topic clustering template instead.
    - **An installation may skip every release with the daily clustering.** The move needs nothing
      this decision removes: it reads the `Topic` table, the traces' `TopicId` and the recorded
      spend. A project the move holds (flag off, no NLP service) keeps its topics and gets no new ones.
    - **When this can ship.** Once every project with topics has its evaluation or is held for a
      named reason. The history may still be on its way for days: it is sent from the saved window
      and position, and needs neither the daily run nor langevals.

## Rollback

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
- No data is deleted: `Topic` and `TopicId` stay.
- Each topic result costs one Postgres read of the move's row and the project's topics and one
  ClickHouse anchor read; a window holds at most 5,000 results a day per project.
