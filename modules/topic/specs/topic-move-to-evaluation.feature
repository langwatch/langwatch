Feature: Projects on the daily topic clustering move to a topic clustering online evaluation
  The upgrade step topic:move-daily-to-evaluation moves each project whose traces got a topic in
  the last 30 days from the daily topic clustering (ADR-051) to a batch-level online evaluation that runs the topic
  clustering engine (ADR-262). It is a tenant step per project, behind
  release_online_evaluations_editor. It creates the evaluator and the online evaluation through
  their owners' APIs, marks the evaluation as the project's default topic evaluation, carries the
  topic names over, sets a daily cap from what the daily clustering spent, and writes the last
  30 days of assigned traces as backfill results. The step only adds. Once a project's evaluation
  exists, its readers read the evaluation and its daily clustering stops writing
  (topic-readers-switch.feature).

  Background:
    Given a project with topics from the daily topic clustering, some given to traces of the last 30 days
    And its organization has release_online_evaluations_editor on

  # --- Which projects move ---

  @unit
  Scenario: A project whose traces got no topic in the last 30 days gets no evaluation
    Given a project with topics whose newest trace with a topic is older than 30 days
    Or a project with topics and no trace with a topic at all
    When the step runs for the project
    Then no evaluator, online evaluation or default topic evaluation is created
    And the project counts as done, and no person is asked to do anything
    And it is so with the editor flag off or with no NLP service configured

  @unit
  Scenario: A project that starts getting topics later is moved then
    Given the step left a project with no topics in the last 30 days as it was
    When the daily clustering gives a trace a topic and the step runs again
    Then the project is moved with its history

  @unit
  Scenario: A project whose recent topics cannot be read waits
    Given the traces of the last 30 days cannot be read
    When the step runs for the project
    Then nothing is created and the project waits for the next pass

  @unit
  Scenario: A move that already created its evaluation goes on without recent topics
    Given an earlier pass created the evaluation and the project has no topics in the last 30 days since
    When the step runs again
    Then the move finishes on the evaluation it created

  # --- Topics evaluations created for projects that never used topics ---
  # The step topic:remove-unused-topic-evaluations, over the projects an earlier release moved.

  @unit
  Scenario: A Topics evaluation the move created and nothing used is removed
    Given the move created a Topics evaluation for a project with no topics in the last 30 days
    And the evaluation has no result and no member changed it or its evaluator
    And the project has traces of the last 30 days
    And it is sure that no trace since 30 days before the evaluation was made had a topic
    When the clean-up runs for the project
    Then the online evaluation is deleted, its evaluator is archived and the project has no default topic evaluation
    And the project's Topic rows are untouched and its daily clustering may run again

  @unit
  Scenario: A Topics evaluation with a result stays
    Given the move created a Topics evaluation for a project with no topics in the last 30 days
    When the evaluation has a live result, or the move sent a result of its history
    Then the clean-up changes nothing

  @unit
  Scenario: A Topics evaluation of a project whose traces still get topics stays
    Given the project's traces got a topic in the last 30 days
    When the clean-up runs for the project
    Then it changes nothing
    And a move that had not finished goes on

  @unit
  Scenario: A Topics evaluation of a project that went idle stays
    Given the move created a Topics evaluation with no result
    And the project has no traces of the last 30 days
    When the clean-up runs for the project
    Then the clean-up changes nothing

  @unit
  Scenario: A Topics evaluation whose project had topics when it was made stays
    Given the project's traces got topics until after the evaluation was made, and none in the last 30 days
    When the clean-up runs for the project
    Then the clean-up changes nothing

  @unit
  Scenario: A Topics evaluation whose project's daily clustering ran in its history stays
    Given a Topics evaluation with no result, and no trace since 30 days before it was made has a topic
    When the daily clustering has a cost or a run over traces since then
    Then the clean-up changes nothing

  @unit
  Scenario: A Topics evaluation whose traces or results may have been deleted stays
    Given a Topics evaluation with no result in a project with traces and no topics in the last 30 days
    When the project's retention does not reach back to 30 days before the evaluation was made
    Or no trace from before that time is left, so a shorter retention may have deleted later ones
    Then the clean-up changes nothing

  @integration
  Scenario: Whether a project's topics are in use is read from its traces at their latest version
    Given projects with a topic in the last 30 days, with only older ones, with no traces, and with topics a later version of the trace removed
    When the step reads whether their topics are in use
    Then only the first is read as in use
    And a trace that was archived counts neither as a trace nor as a topic

  @integration
  Scenario: Errors and skips of a Topics evaluation are not results
    Given an online evaluation with only failed and skipped runs, and one with a label
    When the clean-up reads their results
    Then only the second one has a result

  @unit
  Scenario: A Topics evaluation a member touched stays
    Given the move created a Topics evaluation with no result
    When a member edited, paused or switched on the evaluation, repurposed it, gave its evaluator a version or a label, or runs that evaluator in another online evaluation
    Then the clean-up changes nothing

  @unit
  Scenario: A Topics evaluation something else follows stays
    Given the move created a Topics evaluation with no result
    When an automation, active or paused, follows it, or its filters or query name the evaluation, its evaluator or its name Topics
    Or another online evaluation, enabled or not, reads its results
    Then the clean-up changes nothing, so the automation is not deleted with it

  @unit
  Scenario: The clean-up holds a project whose editor flag is off and goes on once it is on
    Given the move created an unused Topics evaluation, and an earlier clean-up may have stopped halfway
    When release_online_evaluations_editor is off for the project or cannot be read
    Then nothing is removed and the project is held, waiting on the flag or for the next pass
    When the flag is on and the clean-up runs again
    Then the evaluation is removed

  @unit
  Scenario: A Topics evaluation a member created is never touched
    Given a member added a Topics evaluation from the templates
    When the clean-up runs for the project
    Then the member's evaluation and its evaluator stay

  @unit
  Scenario: A Topics evaluation whose use cannot be read waits
    Given the project's topics, its retention, the evaluation's results or what follows it cannot be read
    When the clean-up runs for the project
    Then nothing is removed and the project waits for the next pass

  @unit
  Scenario: A clean-up that stopped halfway goes on where it stopped
    Given the clean-up stopped after any of its writes
    When it runs again
    Then the evaluation is gone, its evaluator is archived and a further run changes nothing

  @unit
  Scenario: A member's change after the clean-up stopped halfway is kept
    Given the clean-up stopped after it marked the project's row, or after it deleted the evaluation
    When a member changes the evaluation or its evaluator, or sets an automation on it, before the clean-up runs again
    Then what the member changed stays
    And an evaluation that stays is the project's default topic evaluation again

  @unit
  Scenario: An evaluation written since it was created is not read as untouched
    Given the system created an online evaluation, enabled
    When it was written more than a second later, or is no longer enabled
    Then it is read as changed

  @unit
  Scenario: A move that stopped after it made the new evaluator goes on with that one
    Given the clean-up removed the project's Topics evaluation and its traces got topics later
    And the move made the new evaluator and could not save the project's row
    When the move runs again
    Then the project has that one evaluator and one online evaluation

  @unit
  Scenario: A project whose evaluation was removed is moved again once its traces get topics
    Given the clean-up removed the project's Topics evaluation
    When the daily clustering gives a trace a topic and the clean-up runs again
    Then the project gets a new evaluator and online evaluation under new ids, with its history

  @unit
  Scenario: The clean-up waits until every process of the previous release is gone
    Given an older worker would create the evaluation again
    Then the clean-up is declared to run only once every serving process ships it, on Cloud and self-hosted

  @integration
  Scenario: The clean-up walks the projects the move wrote a row for
    Given projects with and without a row of the move
    When the clean-up reads its projects a page at a time
    Then it reads each project with a row once and no other

  @integration
  Scenario: A removed evaluation and the one that takes its place are kept on the project's one row
    Given the move created an unused Topics evaluation in Postgres
    When the clean-up removes it and the project's traces get topics later
    Then the project's one row names the new evaluator and online evaluation

  # --- The evaluation it creates ---

  @unit
  Scenario: A project with topics gets an enabled batch-level topic clustering evaluation
    When the step moves the project
    Then the project has an evaluator of type langwatch/topic_clustering
    And an enabled online evaluation at batch level runs it
    And the evaluation runs once a day at the minute the daily clustering ran for the project
    And the project's Topic rows are untouched

  @unit
  Scenario: Moved evaluations run spread across the UTC day, not all at once
    Given 2,400 projects moved to topic clustering evaluations
    When their daily run times are read
    Then every hour of the UTC day holds some of them and no hour holds more than twice its share

  @unit
  Scenario: A project whose traces carry conversation ids is grouped per conversation
    Given traces of the last 30 days carry a conversation id
    When the step moves the project
    Then the evaluation's statement reads one item per conversation from the conversations view

  @unit
  Scenario: A project with no conversation ids is grouped per trace
    Given no trace of the last 30 days carries a conversation id
    When the step moves the project
    Then the evaluation's statement reads one item per trace, with the trace's input as its text

  @integration
  Scenario: Conversation presence leaves out removed traces
    Given the only trace of the last 30 days with a conversation id was archived
    When the step reads whether the project's traces carry conversation ids
    Then it reads that they do not

  @unit
  Scenario: The evaluation becomes the project's default topic evaluation
    When the step moves the project
    Then the topic module answers that evaluation as the project's default topic evaluation

  @unit
  Scenario: A project the step has not moved has no default topic evaluation
    Given the step has not run for the project
    Then the topic module answers no default topic evaluation for it

  # --- The daily cap ---

  @unit
  Scenario: The daily cap is twice the most the daily clustering spent in a day
    Given the daily clustering spent at most 0.60 USD in one day over the last 90 days
    When the step moves the project
    Then the evaluation's daily cap is 1.20 USD

  @unit
  Scenario: A project with little or no clustering spend gets the floor of 1 USD
    Given the daily clustering recorded no spend over the last 90 days
    When the step moves the project
    Then the evaluation's daily cap is 1 USD

  # --- Topic names carry over ---

  @unit
  Scenario: Top-level topics seed the evaluation's topics with their names, centroids and models
    Given the project has 2 topics, each with subtopics
    When the step moves the project
    Then the evaluation keeps 2 topics with the same names, centroids, p95 distances and embeddings models
    And no subtopic is kept

  @unit
  Scenario: Seeding never replaces topics the evaluation already found
    Given the evaluation already keeps topics of its own
    When the step runs again for the project
    Then the evaluation keeps the topics it had

  @integration
  Scenario: Seeding keeps the topics a first window writes at the same time
    Given the evaluation's first window saves its topics while the step seeds the old ones
    Then the evaluation keeps only the window's topics

  @unit
  Scenario: Topics embedded with a model the project no longer uses keep their names on the first window
    Given the old topics were embedded with a model the project no longer uses
    When the step moves the project and the evaluation's first window runs
    Then the window re-embeds the old names with the project's model
    And texts close to an old topic are labelled with its name, and the names are kept

  @unit
  Scenario: The next window keeps the carried-over names
    Given the step seeded the evaluation's topics from the old topics
    When the evaluation's next window groups texts close to an old topic
    Then those texts are labelled with the old topic's name

  # --- History ---

  @unit
  Scenario: Traces of the last 30 days with a topic become backfill results labelled by the topic
    Given 3 traces of the last 30 days were assigned to topics, one in a conversation
    When the step moves the project
    Then each trace has one result of the evaluation with origin backfill and its topic's name as label
    And the trace in a conversation carries its conversation id
    And each result is dated at its trace's time

  @unit
  Scenario: A backfill result is scheduled at its trace's time, as an online result
    Given a backfill result reported for a trace of 20 days ago
    When the evaluation's run is stored
    Then the run is scheduled, started and completed at the trace's time, not when it was written

  @unit
  Scenario: A trace assigned to a subtopic is labelled with its top-level topic
    Given a trace whose topic is a top-level topic and whose subtopic is one of its subtopics
    When the step moves the project
    Then its result's label is the top-level topic's name

  @unit
  Scenario: A trace whose topic no longer exists gets no backfill result
    Given a trace assigned to a topic id the project no longer has
    When the step moves the project
    Then that trace has no backfill result

  @unit
  Scenario: Backfill results start no dependent evaluation
    Given another online evaluation runs after the topic evaluation
    When a backfill result of the topic evaluation is recorded
    Then the dependent evaluation is not queued

  @unit
  Scenario: Backfill results start no automation
    Given an automation reacts to the topic evaluation's results
    When a backfill result is recorded
    Then the automation does nothing, and no label is added or removed

  @unit
  Scenario: Backfill results are not billed and do not count as product use
    When a backfill result is recorded
    Then the billing meter records nothing for it
    And no digest, nurturing signal or evaluation day counts it

  @unit
  Scenario: Results of the online evaluation the move created are not billed
    Given the move created the project's topic clustering online evaluation, marked as system-created
    When one of its daily windows records a result
    Then the billing meter records nothing for it

  @unit
  Scenario: Results of a topic clustering evaluation a member created are billed
    Given a member created a topic clustering online evaluation themselves
    When one of its daily windows records a result
    Then the billing meter records it as one billable event

  @integration
  Scenario: The assigned traces of a window are read in pages, newest first
    Given 5 traces in the last 30 days, 4 of them with a topic and 2 of those in conversations
    When the backfill reads them two at a time
    Then it reads the 4 assigned traces once each, with their conversation ids, over 2 pages

  @unit
  Scenario: Every project moved by any worker shares one sending rate
    Given many projects are moved at the same time after an upgrade, on more than one worker
    When each has a full page of backfill results to send
    Then the pages go out one after another at a fixed number of results a minute
    And a project with few results takes only its own share of that rate

  @unit
  Scenario: A pass stops sending history after five minutes and the next pass goes on
    Given projects with more history than one pass can send in 5 minutes, all of them together
    When the pass has sent for 5 minutes
    Then each project it was sending for keeps its position and waits for the next pass
    And a project it had not reached yet gets its evaluation, and its history on the next pass
    And a project whose evaluation an earlier pass created is left for the next pass without more work
    And the pass goes on to the steps after it

  @unit
  Scenario: Two rounds of history are an hour apart
    Given projects with history left, so a new pass starts about a minute after the last one
    When passes run on any worker within an hour of the pass that last started sending history
    Then they send none and leave the history waiting
    And the first pass after that hour sends for 5 minutes again

  # --- Idempotent, checkpointed, gated ---

  @unit
  Scenario: Running the step twice creates nothing new
    Given the step moved the project
    When it runs again
    Then the project still has one topic clustering evaluator and one online evaluation
    And no backfill result is sent again

  @unit
  Scenario: An interrupted backfill resumes after its last page
    Given the step stopped after the first page of backfill results
    When it runs again
    Then it sends the rest of the backfill results, starting after that page
    And it reuses the evaluation it created

  @unit
  Scenario: A resumed backfill reads the window it started with
    Given the step stopped after the first page of backfill results, or before any result was accepted
    And a day passed, so a trace near the start of the window is now older than 30 days
    When it runs again
    Then it still sends that trace's backfill result

  @unit
  Scenario: A held backfill that runs after live windows gives each trace exactly one result
    Given the move created the evaluation and saved the backfill's window with it
    And the backfill was held while the evaluation's daily windows ran for 3 days
    When the backfill runs
    Then it reads only traces before the start of the evaluation's first live window
    And a trace a live window already judged gets no backfill result

  @unit
  Scenario: The backfill and the live windows meet whenever the evaluation was created
    Given the move creates the evaluation a minute before, on or a minute after the project's daily slot
    When it saves the evaluation's first window start and the backfill's window
    Then the backfill window ends exactly where the first live window starts
    And a trace exactly on that boundary is read by the live window only
    And a member who changes the schedule before the first run still starts there
    And no window runs before a slot has passed after that start

  @unit
  Scenario: A first live run that is late still gives every trace exactly one result
    Given the evaluation's first window start is saved on it
    And its first run comes 2 slots late, or the worker was down longer than the catch-up keeps
    When the batch clock runs it
    Then the windows run back to back from the first window start up to the last slot
    And every trace of the 30 days and after is read by the backfill or one window, never both

  @unit
  Scenario: A first window a crash left failed is read again
    Given the worker claimed the evaluation's first window and crashed before it read any trace
    And the clock recorded that window as crashed
    When the batch clock runs the evaluation again
    Then it claims that window again from the first window start and reads it
    And so it does for a crash an earlier release recorded as failed for taking longer than an hour
    And a window that failed for any other reason is not read again

  @unit
  Scenario: A first window waiting for retry is recovered after the evaluation's hour changes
    Given the worker claimed the evaluation's first window, ending at midnight, and crashed
    And the clock recorded that window as failed for taking longer than an hour
    And a member then moved the evaluation's daily hour from midnight to noon
    When the batch clock runs the evaluation again
    Then it claims that window again by its recorded start and end and reads it once
    And the first noon window after it starts where the last window ended

  @unit
  Scenario: Time before a later earliest window is caught up after the evaluation's hour changes
    Given an older release recorded the evaluation's earliest window starting after its first window start
    And a member then moved the evaluation's daily hour so no slot falls on that window's start
    When the batch clock runs the evaluation again
    Then the owed time is read up to that window's start, each trace once

  @unit
  Scenario: After a rollback and re-upgrade the time before the earliest window is caught up
    Given the evaluation's first window start is saved on it
    And an older release recorded its windows starting later than that
    When the batch clock runs the evaluation again
    Then the windows from the first window start up to the earliest recorded window run
    And they keep within the catch-up limit, the oldest reaching back to the first window start

  @unit
  Scenario: A row without a saved backfill window sends no history
    Given the move's row has no saved backfill window
    When the backfill runs
    Then it reads no trace and sends no result
    And it stops as another pass's move, held for the next pass, rather than picking a window of its own

  @unit
  Scenario: An evaluation deleted during the backfill stops it
    Given the step is writing backfill results
    When a member deletes the evaluation between two pages
    Then no further page is sent and the move finishes with no default topic evaluation

  @unit
  Scenario: An evaluation a member deleted stays deleted and is no default
    Given the step created the evaluation and a member deleted it
    When the step runs again for the project
    Then the move finishes without sending backfill results or creating another evaluation
    And the project has no default topic evaluation

  @unit
  Scenario: An evaluation a member turned into another kind is no default and gets no history
    Given the step created the evaluation
    When a member changes it in place to another check type, level or evaluator
    Then the step sends no further backfill page and finishes the move
    And the project has no default topic evaluation
    And so it does when the change came before the move marked the evaluation created

  # Two passes can run the step for one project at once after a lease expiry. Every write to the
  # move's row lands only on the version its pass last read; a refused pass reloads the row and
  # adopts what is saved. The evaluator and the online evaluation carry ids derived from the
  # project, so every pass targets the same two objects and the move never deletes one.

  @unit
  Scenario: Every pass targets the same evaluator and online evaluation, derived from the project
    Given two passes run the step for the same project at once
    When both create the evaluator, or the other pass creates and marks the online evaluation first
    Then the project has one evaluator under the system slug and one online evaluation
    And the pass behind goes on with them

  @unit
  Scenario: The online evaluation is created only while the move's row is not marked
    Given the move's row does not mark its online evaluation created
    When the evaluation is missing, exists already, or another pass creates it at once
    Then the step ends with one online evaluation under the derived id and marks it created

  @unit
  Scenario: A member's delete sticks once the move marked the evaluation created
    Given a pass read the move's row before another pass created, marked and finished the evaluation
    When a member deletes the evaluation and the first pass goes on
    Then the first pass creates nothing, and the evaluation stays deleted on every later run

  @unit
  Scenario: An evaluation a member edited while its creator was paused is never deleted
    Given a pass created the online evaluation and paused before marking it created
    When another pass adopts it and finishes the move, and a member then edits it in place
    And the paused pass resumes
    Then the paused pass stops without deleting anything and the edited evaluation stays
    And a later run reports the move as already done

  @unit
  Scenario: A move whose evaluator a member archived before its evaluation existed finishes
    Given the move saved its row with its evaluator, and a member archived that evaluator
    When the step creates the online evaluation and it is refused for the missing evaluator
    Then the move finishes with no evaluation and no default topic evaluation
    And a later run creates nothing

  @unit
  Scenario: An older evaluator holding the move's derived id moves it to the next id
    Given an evaluator created before this release, under a caller's id, holds the move's derived evaluator id
    And it is in another project, or in this project under another slug
    When the move creates its evaluator
    Then the evaluator store refuses that id as evaluator_id_taken
    And the move creates its evaluator under the next derived id, leaving the older one as it was

  @unit
  Scenario: Every pass walking the derived evaluator ids lands on the same id
    Given the move derives its evaluator ids in a fixed order, from index 0 up to a cap of 5
    When two passes walk them, at once or one after the other
    Then each adopts this project's evaluator under the system slug on the first id that has one
    And both run the same evaluator
    And a create refused for any reason other than a taken id fails the pass instead of walking on

  @unit
  Scenario: A move whose derived evaluator ids are all taken finishes as evaluator_id_taken
    Given older evaluators hold every derived evaluator id up to the cap
    When the move runs
    Then it finishes as evaluator_id_taken, with no evaluator, no online evaluation and no default

  @unit
  Scenario: A member cannot create an evaluator under the id the move derives
    Given a member of another project knows the id the move derives for a project's evaluator
    When they create or copy an evaluator and send that id
    Then the id they sent is dropped and the evaluator gets a generated one

  @unit
  Scenario: A pass whose write was refused adopts the saved window and position
    Given the step is writing backfill results
    When another pass saves a different window and position first
    Then this pass goes on from the saved position in the saved window
    And the move finishes with the full history of that window

  @unit
  Scenario: A pass stops sending history once another pass took the move over
    Given the step is writing backfill results
    When another pass finishes the move, so this pass's saved position is not accepted
    Then this pass sends no further page and the project waits for the next pass

  @unit
  Scenario: An interrupted move reuses the evaluator it already created
    Given the step created the evaluator and stopped before the online evaluation
    When it runs again
    Then it creates the online evaluation for that evaluator and no second evaluator

  @unit
  Scenario: An organization with the flag off is held and moved once the flag is on
    Given the organization has release_online_evaluations_editor off
    When the step runs for the project
    Then nothing is created and the project is held, waiting on the flag
    When the flag is turned on and the step runs again
    Then the project is moved

  @unit
  Scenario: Without the NLP service a project keeps the daily clustering
    Given an install with no NLP service configured, whose daily clustering runs on LangEvals
    When the step runs for the project
    Then nothing is created and the project is held, waiting on the service

  @unit
  Scenario: The move waits until every process of the previous release is gone
    Given an older worker would handle backfill results as new ones
    Then the step is declared to run only once every serving process ships it

  @unit
  Scenario: Every project gets its evaluation before any history is sent
    When the step runs for a project that has no evaluation from the move yet
    Then the evaluation is created, its topics are seeded and it is the default topic evaluation
    And the project waits, with its history left for the next pass
    When the step runs again
    Then the backfill results are sent and the project is moved

  @unit
  Scenario: A project held before its history gets it on the next pass, once
    Given an earlier pass created the evaluation and seeded its topics, then held before any history
    When the step runs for the project
    Then the backfill results are sent and the project is moved
    And no second evaluation is created
    When the step runs again
    Then no backfill result is sent twice

  @unit
  Scenario: A project whose evaluation cannot be saved is held with the reason
    Given saving the online evaluation is refused
    When the step runs for the project
    Then the project is held with the refusal as its reason
    And no default topic evaluation is marked

  @unit
  Scenario: The move writes the statements every topic evaluation of LangWatch's reads
    When the step picks the statement of a trace-level or a conversation-level topic evaluation
    Then it is the one the topic contract holds, which the evaluation's windows read again

  @integration
  Scenario: The default topic evaluation and the move's progress are kept per project
    When the move marks a project's default topic evaluation and saves backfill progress
    Then reading the project returns the evaluation and the progress
    And marking it again keeps one row

  @integration
  Scenario: Every write to the move's row lands only on the version its pass last read
    Given a pass read the move's row
    When another write lands first
    Then this pass's write answers that it did not land and the row keeps the other write
    And of two writes on the same version at once, exactly one lands

  @integration
  Scenario: Two passes moving one project at once leave one schedule, one window and the full history
    Given two passes run the step for the same project, interleaved at every write to its row
    When both have stopped
    Then the project has one online evaluation, none was created and dropped, and the row names it and is finished
    And every page was read over one window
    And every assigned trace has a backfill result on that evaluation
    And a pass paused after creating it, resumed once another pass adopted and finished it and a member edited it, deletes nothing

  @integration
  Scenario: The most the daily clustering spent in a day is read from its cost rows
    Given clustering cost rows on three days of the last 90, and one older
    Then the most spent in one day counts only the last 90 days

  # --- Rollback ---

  @unit
  Scenario: The previous release reads what the move wrote
    Given the move created a topic clustering evaluation and backfill results with conversation ids
    Then the evaluator's engine is the specialised kind the previous release parses
    And a backfill result reported with a conversation id parses on a release that does not know it, which drops the id
