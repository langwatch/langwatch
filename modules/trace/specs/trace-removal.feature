@trace @trace-removal
Feature: Archive traces and delete them forever (GDPR)
  As a project admin
  I want to archive traces I no longer want to see, and erase every trace of a person who asked
  So that test runs stop cluttering the project and an erasure request can be shown to an auditor

  Two ways remove a trace. Archive is everyday clean-up: the trace leaves every view at once and
  is erased with the rest of the project's data when its retention ends; an admin can restore it
  until then. Delete forever (GDPR) files an erasure request: the traces are hidden everywhere at
  once and erased from storage within a few hours, and the request is recorded with who asked,
  when, why and how many. Neither one lowers usage. Decision: ADR-217.

  Background:
    Given an organization "ACME" with the projects "support-agent", "triage" and "content"
    And Ana is an Admin of every project and Ben is a Member

  # ── Who may remove traces ───────────────────────────────────────────────

  @unit
  Scenario: Removing traces takes its own permission, held by the Admin role
    When the built-in roles are listed
    Then the Admin role carries "traces:delete"
    And the Member, Viewer and Lite member roles do not

  @unit
  Scenario: The new permission moves no existing permission's index
    When the permission registry is enumerated
    Then "traces:delete" comes after every permission declared before it
    And every earlier permission keeps its index

  @unit
  Scenario: An API key never carries the permission to remove traces
    When the permissions an API key or a CLI login can carry are listed
    Then "traces:delete" is not one of them

  @integration
  Scenario: A member cannot archive a trace
    Given Ben opens a trace in "support-agent"
    When Ben asks to archive it
    Then the request is refused as forbidden
    And the trace stays visible

  @integration
  Scenario: A member cannot file an erasure request
    When Ben asks to delete a trace forever (GDPR)
    Then the request is refused as forbidden
    And no erasure request is recorded

  # ── Archive ─────────────────────────────────────────────────────────────

  @integration
  Scenario: An archived trace leaves the traces table at once
    Given a trace "test test ignore" in "support-agent"
    When Ana archives it
    Then the traces table no longer lists it
    And the trace's spans, evaluations and analytics rows are no longer read

  @integration
  Scenario: An archived trace's Instant Evals results are hidden with it
    Given a trace with an Instant Evals result
    When Ana archives it
    Then the result is no longer read for that trace

  @integration
  Scenario: Archiving several traces from the selection bar archives each of them
    Given three test traces selected in the traces table
    When Ana archives the selection
    Then all three leave the traces table together

  @integration
  Scenario: An archived trace is answered with when it will be erased
    Given a project whose traces are kept for 90 days
    When Ana archives a trace that arrived on Dec 2, 2026
    Then the answer says it is erased on Mar 2, 2027

  @integration
  Scenario: Restoring an archived trace puts it back everywhere
    Given a trace Ana archived
    When Ana restores it
    Then the traces table lists it again
    And its spans and evaluations are read again

  @integration
  Scenario: LangWatch SQL leaves out an archived trace and answers it again once restored
    Given a trace Ana archived in "support-agent"
    When a LangWatch SQL query reads the project's traces, spans and evaluations
    Then the archived trace is not in the answer
    And once Ana restores it, the same query answers it again

  @unit
  Scenario: LangWatch SQL stays readable until its reader may read the removals
    Given the LangWatch SQL reader does not yet hold its grant on the trace removals
    When LangWatch SQL is provisioned
    Then no view reads the removals, so every query still answers
    And once the reader holds the grant, the next provisioning pass makes each trace view leave removed traces out

  @unit
  Scenario: Re-provisioning LangWatch SQL never leaves its reader without a grant
    Given the LangWatch SQL reader holds its grants
    When provisioning runs again with a grant added
    Then the reader and its settings profile are changed in place, never dropped and created again
    And one statement replaces the reader's whole grant set, so no query sees it with none

  @integration
  Scenario: Archiving and restoring are recorded in the audit log
    When Ana archives a trace and restores it
    Then the audit log holds one entry for each, naming Ana and the project

  @integration
  Scenario: Archives are not listed as erasure requests
    When Ana archives a trace
    Then the Data deletion request history is unchanged

  @integration
  Scenario: Undo right after an archive keeps the trace visible
    Given Ana archives a trace
    When she clicks Undo before the archive reached storage
    Then the trace is visible once both are handled, in whichever order

  @integration
  Scenario: A restore handled after a delete never brings the trace back
    Given a trace that is archived
    When Ana asks to restore it and it is deleted forever (GDPR) before the restore is handled
    Then the trace stays hidden

  @integration
  Scenario: A trace already deleted forever cannot be restored
    Given a trace deleted forever (GDPR)
    When Ana asks to restore it
    Then the request is refused because the trace was deleted

  # ── Delete forever (GDPR) ───────────────────────────────────────────────

  @integration
  Scenario: Deleting a trace forever hides it at once and records an erasure request
    Given a trace "Find the order for jane@acme.com" in "support-agent"
    When Ana deletes it forever (GDPR) with the reference "DSR-2291"
    Then the trace leaves the traces table at once
    And an erasure request is recorded for 1 trace with Ana as the requester and "DSR-2291" as the reference
    And its status is "Marked for deletion"

  @integration
  Scenario: The background job erases the trace's rows from storage
    Given an erasure request marked for deletion
    When the erasure job runs
    Then no span, summary, analytics or evaluation row of those traces is left in storage
    And the trace's events are erased from the event log, keeping only the erasure record's own events
    And the events of the evaluations sent with those traces are erased, with their label and details
    And the request's status is "Done" with the time it finished

  @integration
  Scenario: The erasure job erases a run's results of the traces and the verdicts on them
    Given an experiment run holds results of an erased trace and of a kept trace
    And evaluators judged both results, and a comparison judged each row's outputs
    When the erasure job runs
    Then the erased trace's result, its verdicts and its row's comparison are erased as events and as rows
    And the run's totals are folded again from the results left

  # A run executed without an experiment stores no result rows, only events.
  @integration
  Scenario: The erasure job erases the results of a run recorded without an experiment
    Given a run recorded without an experiment holds results of an erased trace and of a kept trace
    And evaluators judged both results
    When the erasure job runs
    Then no event of the project holds the erased trace's content
    And the run keeps its other result and the verdict on it
    And the run's progress is folded again from the results left

  @integration
  Scenario: A retry still rebuilds a run whose events naming the traces are already erased
    Given the erasure job erased the events of a run recorded without an experiment
    And it failed before it rebuilt the run
    When the erasure job runs again
    Then the run's progress is folded again without the erased trace's content

  @integration
  Scenario: A run whose old row takes long to delete is deleted and rebuilt once
    Given the erasure job rebuilds an experiment run and ClickHouse is slow to delete its old row
    When the job asks again on its last attempt, while the delete runs and after it finished
    Then each earlier attempt ends as a wait, which is no failure
    And the server ran one delete of the run's row, and the row left holds the results left

  @unit
  Scenario: A session whose old row takes long to delete makes the erasure wait
    Given the erasure job rebuilds a coding agent session whose old row is still being deleted
    When the rebuild stops waiting, on the job's last attempt
    Then the attempt ends as a wait, and no failure is recorded
    And once the delete finished the next attempt erases the traces

  @unit
  Scenario: A rebuilt run or session holds nothing of the erased traces while a replica is behind
    Given the deletes of the traces' events are done, and the server that answers still returns them
    When the erasure job rebuilds the runs and sessions
    Then their rows hold the other traces' events only

  @integration
  Scenario: A session's row is deleted once per erasure and a rebuilt one stays
    Given ClickHouse is slow to delete a coding agent session's row for an erasure
    When the row is stored again and the same erasure asks for the delete once more
    Then the erasure is told to wait while the delete runs
    And the old row is gone and the new one stays

  @integration
  Scenario: The erasure job erases the traces' annotations, pins, sent alerts and voice sessions
    Given an erasure request marked for deletion
    And the traces have annotations, queue items, a pin, a sent alert and a voice session
    When the erasure job runs
    Then none of those rows is left for the erased traces
    And the same rows of other traces and of other projects are kept
    And running the job again changes nothing

  @integration
  Scenario: The erasure moves through its statuses in order
    Given an erasure request
    When the erasure job starts and then finishes
    Then the status goes from "Marked for deletion" to "Erasing" to "Done"

  @integration
  Scenario: Deleting forever also erases the traces' stored media
    Given a trace deleted forever that holds one image alone and shares another with a trace that is kept
    When the erasure job runs
    Then the image only that trace held is deleted from file storage
    And the shared image stays for the trace that is kept

  @integration
  Scenario: The request is done only when every owner erased every chunk
    Given an erasure request whose traces have rows owned by trace and media owned by Stored Object
    When the trace rows are erased but the media delete fails
    Then the request stays "Erasing"
    And it is "Done" once the retried media delete succeeds

  @integration
  Scenario: An owner that keeps failing marks the request failed, naming the owner
    Given an erasure request whose evaluation rows cannot be deleted
    When evaluation has used all its retries on a chunk
    Then the request's status is "Failed" and the record names evaluation and the reason
    And the other owners' progress on that chunk is kept

  @integration
  Scenario: Retrying a request failed by one owner asks only that owner again
    Given an erasure request that reads "Failed" because evaluation gave up on a chunk
    When Ana retries it
    Then the chunk is marked again for evaluation only
    And the owners that already erased it do not erase it again
    And the request is "Done" once evaluation erases it

  @integration
  Scenario: Deleting forever also erases the evaluated inputs held in file storage
    Given a trace deleted forever whose evaluation inputs were too large to keep in the run
    And another trace that is kept has an evaluation with the same inputs
    When the erasure job runs
    Then the inputs object only the erased trace's runs named is deleted from file storage
    And the shared inputs object stays for the trace that is kept

  @unit
  Scenario: Owners that finish at the same moment are all counted
    Given every owner of an erasure request finishes within the same second on several workers
    When they report it
    Then the request counts every one of them and reads "Done"

  @integration
  Scenario: A failed erasure is retried and never reported done
    Given an erasure request whose storage delete fails once
    When the erasure job runs again
    Then the request finishes as "Done" only after every project is erased

  @integration
  Scenario: An erasure whose retries run out reads Failed
    Given an erasure request whose storage delete fails on every retry
    When the erasure job has used all its retries
    Then the request's status is "Failed" and the record names the project and the reason
    And the traces stay hidden and nothing is retried on its own

  @integration
  Scenario: Retrying a failed erasure marks its failed traces again and finishes it
    Given an erasure request that reads "Failed"
    When Ana retries it and the storage delete now succeeds
    Then the status goes back to "Erasing" and then "Done"
    And retrying it a second time while it is erasing changes nothing

  @integration
  Scenario: A delete that outlasts one attempt keeps the request erasing until it is done
    Given an erasure request with one storage delete that runs for longer than an attempt waits
    When the erasure job asks again on its last attempt and the delete still runs
    Then the request stays "Erasing" and no attempt is spent
    And it is "Done" once the delete is done, without a Retry

  @integration
  Scenario: A retry keeps the date the traces start from
    Given an erasure request that reads "Failed" and whose traces were marked with the date they start from
    When Ana retries it
    Then the failed traces are marked again with the same date

  @unit
  Scenario: A retry of traces marked without a start date names none
    Given an erasure request that reads "Failed" and whose traces were marked without a start date
    When Ana retries it
    Then the failed traces are marked again without a start date

  @unit
  Scenario: The requester is emailed when an erasure fails
    Given Ana filed an erasure request for user ID "cust_8812" with the reference "DSR-2291"
    When an owner gives up on its traces
    Then Ana gets an email saying some data is not deleted yet and to press Retry on the request's record
    And the email says the traces stay hidden and holds no trace content or server error

  @unit
  Scenario: A request that fails in several places is one email until it is retried
    Given an erasure request on which two owners give up
    When both failures are recorded
    Then the first one asks for the email, so Ana gets one whichever provider sends it
    And a failure after a Retry is a new email

  @unit
  Scenario: No email goes out for a failure that a Retry already took up
    Given an erasure request that failed and was retried before its failure email was sent
    When the failure is handled
    Then no email is sent

  @unit
  Scenario: Every failed erasure is counted and logged for our own alerts
    Given an erasure request on which evaluation gives up, filed by someone with no live address
    When the failure is recorded
    Then the count of failed erasures goes up for evaluation
    And one error line names the request and evaluation, even though no email is sent

  @unit
  Scenario: A failure recorded on a request reaches its requester and our alerts
    Given an erasure request filed by Ana
    When an owner gives up on its traces, or marking them gives up
    Then Ana is emailed and the failure is counted for the step that failed
    And a failure is counted too when the requester has no address

  @integration
  Scenario: A failed request shows Failed with a Retry action
    Given an erasure request that reads "Failed"
    When Ana opens Data deletion and the request's record
    Then the request history and the record show "Failed" with a Retry button
    And the record says the traces stay hidden until it is retried

  @unit
  Scenario: The requester is emailed when the erasure is done
    Given Ana filed an erasure request for user ID "cust_8812" with the reference "DSR-2291"
    When every trace of the request is erased
    Then Ana gets one email saying the request is done, with the trace count, the reference and a link to its record
    And the email holds no trace content

  @integration
  Scenario: A link to a trace deleted forever shows only that it is gone
    Given a trace deleted forever (GDPR)
    When someone opens a link to it
    Then the trace reads as deleted, with no content and no way to restore it

  @integration
  Scenario: A link to an archived trace says when it will be erased
    Given an archived trace
    When someone opens a link to it
    Then the trace reads as archived, with who archived it, when, and the erase date

  @unit
  Scenario: A share link opened just before an archive does not show the trace from its cache
    Given a link to a trace whose shared page was opened a moment ago
    When Ana archives the trace, or deletes it forever
    Then the next open of the link reads the trace as it is now, not the cached page
    And links to other traces keep their cached pages

  @unit
  Scenario: A chart read just before an archive does not show the trace from its cache
    Given a chart of "support-agent" read a moment ago, while it held the trace
    When Ana archives the trace, or deletes it forever
    Then the next read of the chart leaves the trace out, not the cached answer

  # ── A person's data (Settings, Data deletion) ───────────────────────────

  @integration
  Scenario: Finding a person's traces counts them per project before anything happens
    Given 1,102 traces with user ID "cust_8812" in "support-agent" and 182 in "triage"
    When Ana finds traces by user ID "cust_8812"
    Then the answer is 1,284 traces, 1,102 in "support-agent", 182 in "triage" and 0 in "content"
    And nothing is hidden or deleted

  @integration
  Scenario: Erasing a person covers every project in the organization by default
    Given traces with user ID "cust_8812" in "support-agent" and "triage"
    When Ana deletes that person's data forever (GDPR) without narrowing the projects
    Then every trace with that user ID in both projects is hidden at once
    And one erasure request is recorded for user ID "cust_8812" with 1,284 traces

  @integration
  Scenario: A person's traces are marked by the worker, page by page
    Given a person with more traces than one page in "support-agent" and one in "triage"
    When Ana deletes that person's data forever (GDPR)
    Then filing the request marks no trace itself
    And the worker marks every page of both projects under one request
    And the record reads "Marked for deletion" until every page is marked, then "Erasing", then "Done"

  @integration
  Scenario: Marking that stops part way goes on from the page it stopped at
    Given the second page of a person's traces cannot be read once
    When the worker tries it again
    Then it marks that page and the ones after it, and no page twice

  @integration
  Scenario: Marking that keeps failing reads Failed, and Retry marks the rest
    Given the second page of a person's traces cannot be read on any try
    When the worker has used all its retries
    Then the request's status is "Failed" and the record says marking stopped, in which project and why
    And the traces already marked are erased and the rest stay visible
    And once Ana retries it, the rest is marked and the request is "Done"

  @integration
  Scenario: A person's first marking read that finds nothing is read again, and every trace is erased
    Given a person's erasure filed with 5 traces in "support-agent"
    And the first read of that person's traces there finds nothing once
    When the worker marks them
    Then it reads them again after a pause, marks all 5 and erases them
    And the record reads "Done", with 5 traces filed and 5 erased

  @integration
  Scenario: Marking that keeps finding fewer traces than were filed reads Failed with the difference
    Given a person's erasure filed with 5 traces in "support-agent"
    And every read of that person's traces there finds nothing
    When the worker has read them again its stated number of times
    Then the request's status is "Failed" and the record says marking found 0 of the 5 traces filed
    And the record shows 5 traces filed and 0 erased, and Retry marks them again

  @integration
  Scenario: Traces another request for the same person erased in between are not missing
    Given a person's erasure filed with 5 traces in "support-agent"
    And an earlier request for that person erased them before this one marked any
    When the worker marks this request and finds none of them
    Then this request reads "Done", with 5 traces filed and 0 erased

  @integration
  Scenario: Traces retention erased in between are not missing
    Given a person's erasure filed for traces whose newest started longer ago than the project keeps traces
    When the worker finds none of them
    Then the request reads "Done"

  @unit
  Scenario: A request filed before the filed count was recorded reads as it did
    Given an erasure request whose filing recorded no count per project
    When its marking finds fewer traces than it counted
    Then it finishes as it did before, and its record has no filed count of its own

  @integration
  Scenario: The record of a request names how many traces were filed and how many were erased
    Given a request filed with 5 traces of which 3 are erased so far
    When Ana opens Data deletion and the request's record
    Then the history reads "3 of 5 erased" and the record reads 5 traces filed and 3 erased

  @integration
  Scenario: A project read again while another is short keeps every page counted once
    Given a person's erasure filed in "support-agent" with 1,200 traces and in "triage" with 5
    And triage's first marking read finds nothing, so the step runs again
    When the step runs again before support-agent's own second page is marked
    Then every trace in both projects is erased and counted once, with no chunk number used twice
    And a project that already finished keeps its count, and a trace that arrived since is kept

  @integration
  Scenario: A request filed before the filed count was recorded shows only what is known
    Given a request filed before the filed count was recorded, with 3 traces erased
    When Ana opens Data deletion, the request's record and its CSV
    Then the history reads "3 erased" and the record and the CSV read "Not recorded" for traces filed

  @integration
  Scenario: Projects the requester cannot remove traces from are left out
    Given Ana is an Admin of "support-agent" but only a Member of "triage"
    When Ana deletes the data of user ID "cust_8812" forever (GDPR)
    Then only the traces in "support-agent" are hidden

  @integration
  Scenario: A requester who can remove traces in no project is refused
    Given Ben is a Member of every project and has only his own personal workspace to himself
    When Ben finds traces by user ID "cust_8812" or deletes that person's data forever (GDPR)
    Then the request is refused as forbidden
    And no erasure request is recorded

  @integration
  Scenario: Traces that arrive later with the same user ID are kept
    Given a finished erasure request for user ID "cust_8812"
    When a new trace with user ID "cust_8812" arrives
    Then the new trace is listed in the traces table

  @integration
  Scenario: Late spans of an erased trace are dropped at ingest
    Given a trace deleted forever (GDPR) and a trace Ana archived
    When a late span of each trace arrives
    Then the erased trace's span is stored nowhere, with no media and no event
    And the archived trace's span is ingested as before

  @unit
  Scenario: A span still queued when its trace was deleted is never stored
    Given a span was accepted and its first write failed
    And its trace was then deleted forever (GDPR)
    When the queue writes the span again, however late
    Then no span, summary or analytics row of the trace is stored
    And another trace's queued span is stored as before

  @unit
  Scenario: A trace event recorded after its trace was deleted is not stored
    Given a command of a trace was queued before the trace was deleted forever
    When the command runs after the deletion
    Then no event of the trace is stored

  @unit
  Scenario: A write that its trace's deletion overtakes is erased once it is stored
    Given a trace is deleted forever while a slow write of it runs
    When the write ends after the erasure may have deleted the trace's rows
    Then what it wrote is erased

  @unit
  Scenario: A retried write leaves nothing of a trace deleted since its first attempt
    Given a slow write of a trace landed after the trace was deleted forever
    And erasing what it stored fails
    When the queue retries the write
    Then the retry erases those rows before it succeeds, and writes none

  @unit
  Scenario: A worker that stops after storing a deleted trace leaves nothing once retried
    Given a worker stored rows of a trace and stopped before it checked for deletions
    And the trace is deleted forever
    When the queue delivers the write again
    Then those rows are erased
    And another trace's record in the same batch is stored as before

  @integration
  Scenario: A retried write finds whatever kind of row the deleted trace still has
    Given a deleted trace whose only stored row is an event, or an entry of the event id index
    When the queue delivers a late write of it
    Then that row is erased

  @unit
  Scenario: Late writes that ask during an erase get one of their own
    Given the rows of one late write are being counted
    When another late write of the project asks
    Then its rows are counted and erased after that, also when the first erase fails

  @unit
  Scenario: A refused erase does not repeat the write of the batch's other traces
    Given a batch names a deleted trace that still has rows, and a trace that exists
    When erasing those rows fails
    Then nothing of the batch is written until the retry has erased them

  @unit
  Scenario: A summary ClickHouse stores a moment after the write answers is erased too
    Given a trace is deleted forever while a slow write of its summary runs
    When ClickHouse stores the summary shortly after it answered the write
    Then the summary is erased

  @integration
  Scenario: Over a thousand deleted traces do not hold up a write of the others
    Given more traces were deleted forever than one delete of events may name
    When one write names them all and a trace that still exists
    Then the trace that still exists is stored
    And whatever rows the deleted traces still had are erased

  @unit
  Scenario: A state cached by a write its trace's deletion overtakes is dropped
    Given a trace is deleted forever while a slow write of its summary runs
    When the write ends and what it stored is erased
    Then the cached summary is dropped with it, also when that erase fails

  @unit
  Scenario: A late write of a deleted trace drops the state an earlier write cached
    Given a trace's summary is cached and the trace is then deleted forever
    When a late write of its summary arrives
    Then the cached summary is dropped, also when erasing the trace's rows fails

  @integration
  Scenario: Over a thousand traces are erased in one call
    Given more traces than one delete of events may name
    When the worker erases them together
    Then no row or event of any of them is left

  @unit
  Scenario: The erasure waits until every trace reads as deleted
    Given traces were deleted forever, and one is not recorded as deleted yet
    When the worker starts to delete their rows
    Then it deletes nothing and tries again later

  @unit
  Scenario: Traces recorded as deleted late are erased once every process knows of it
    Given traces were deleted forever and were recorded as deleted much later
    When the worker starts to delete their rows
    Then it deletes them only when no process can still take them for existing traces

  @unit
  Scenario: The traces' media waits for the same record of the deletion
    Given traces were deleted forever, and one is not recorded as deleted yet
    When the worker starts to delete their media
    Then it deletes none of it until all of them have been recorded long enough

  @unit
  Scenario: Another module's late write learns of a deletion at once
    Given a project that deleted a trace forever before
    And another of its traces was just found not deleted
    When that trace is deleted forever and another module asks about it
    Then the answer names it

  @unit
  Scenario: An evaluation sent with a trace is not stored once the trace is deleted
    Given an evaluation sent with a trace is queued
    When the trace is deleted forever before the evaluation is recorded
    Then no event of the evaluation is stored

  @unit
  Scenario: A late write waits while the deleted traces cannot be read
    Given the record of deleted traces cannot be read
    When a queued span is written
    Then nothing is stored and the queue retries it

  @unit
  Scenario: The erasure starts only once every process knows of it
    Given a person deletes traces forever
    When the worker schedules the deletes of the traces' rows and media
    Then each one runs 90 seconds after the traces were marked

  @unit
  Scenario: Another owner's late event of a deleted trace is not written
    Given a trace of a coding session, an experiment, a simulation or an annotation was deleted forever
    When an event naming the trace is recorded, or its queued write runs, after the deletion
    Then no event or row of it is stored
    And the events of other traces are stored as before

  @integration
  Scenario: An owner's stored event is erased although its projection was refused
    Given an event of a coding session or a simulation was stored just before its trace was deleted
    And its projection ran after the deletion and was refused, so no row names the trace
    When the owner erases the trace
    Then the event is erased
    And the events of other traces stay

  @unit
  Scenario: A retry still finds what an earlier attempt erased the events of
    Given an owner found a session or a run only by its stored events
    And its erase stopped after those events were gone
    When the erase is retried
    Then the session or run is found again and the erase is finished

  @unit
  Scenario: A retry leaves out the verdicts an earlier attempt found, though its read finds none
    Given an attempt found the verdicts on a trace's results and stopped before the run was rebuilt
    And one replica finished the delete while another still answers the erased events
    When the erase is retried and its first read finds no verdict
    Then the rebuilt run counts none of those verdicts

  @unit
  Scenario: Another owner's late write waits while the deleted traces cannot be read
    Given the record of deleted traces cannot be read
    When an owner is about to write a row or event that names a trace
    Then nothing is written and the queue retries it

  @unit
  Scenario: An Instant Evals judgment that ends after its trace was deleted is not kept
    Given a trace was deleted forever while Instant Evals judged it
    When the judgment is about to be kept
    Then no judgment or result of the trace is stored
    And the judgments of other traces are kept

  @integration
  Scenario: Erasing a trace removes the evaluations OpenTelemetry reported on it
    Given a trace with one evaluation from a log record and one from a span event
    When the trace's evaluations are erased
    Then no run or event of either is left
    And another trace's evaluations stay

  @unit
  Scenario: An evaluation that finishes after its trace was deleted stores nothing
    Given a trace was deleted forever
    When an evaluation of it finishes or is reported
    Then no run, event or input of it is stored

  @unit
  Scenario: An evaluation still queued when its trace was deleted is erased as it is stored
    Given an evaluation was recorded before its trace was deleted forever
    When it is stored after the deletion
    Then its run and its event are erased

  # A delete sent before does not cover the run, and the replica asked may not hold the run yet.
  @integration
  Scenario: A late evaluation's delete is sent whatever was sent before
    Given a trace whose evaluations were erased, and one more stored just now
    When that evaluation is erased
    Then new deletes are sent for its run and its event, without asking whether rows are left
    And the evaluation does not wait for them

  @unit
  Scenario: A log record that arrives after its trace was deleted is dropped
    Given a trace was deleted forever
    When a log record correlated to it or naming it arrives
    Then the sender is answered as accepted
    And the record and its media are not stored

  @unit
  Scenario: A log record still queued when its trace was deleted is not stored
    Given a log record was queued before its trace was deleted forever
    When it is processed after the deletion
    Then no row or event of it is left

  @integration
  Scenario: The erasure record keeps the user ID as typed and no trace content
    When Ana reads the record of an erasure request for user ID "cust_8812"
    Then it names the user ID "cust_8812", the projects, the trace count, who asked, when and each status change
    And it holds no input, output or span content of any trace

  @integration
  Scenario: The request history lists only GDPR erasure requests, newest first
    Given two erasure requests and one archive
    When Ana opens Data deletion
    Then the history lists the two requests, newest first

  @integration
  Scenario: A member does not see the request history
    When Ben asks for the Data deletion request history
    Then the request is refused as forbidden

  @integration
  Scenario: The page, the record and its downloads say what a deletion keeps
    Given a budget per end user keeps the user ID in its running total, its alerts and the requests charged to it
    When Ana opens Data deletion, a request's record, or downloads the record as PDF or CSV
    Then each says the user ID stays in that budget, and how long a queued budget update can hold it

  @integration
  Scenario: The confirm button stays off until the confirmation word matches
    Given the Delete forever (GDPR) dialog for one trace
    When the typed word is not "delete"
    Then the confirm button is disabled
    And it turns on once "delete" is typed

  @integration
  Scenario: Erasing a person is confirmed by typing their user ID
    Given the Delete forever (GDPR) dialog for user ID "cust_8812"
    When "cust_8812" is typed
    Then the confirm button turns on

  @integration
  Scenario: An empty user ID cannot be searched
    When Ana finds traces by an empty user ID
    Then the request is refused as invalid

  @integration
  Scenario: A person with no traces files nothing
    Given no trace carries user ID "cust_0000"
    When Ana tries to delete that person's data forever (GDPR)
    Then the request is refused because no trace matches
    And no erasure request is recorded

  # ── Gateway spend ───────────────────────────────────────────────────────

  @integration
  Scenario: The erasure job clears the end user from the gateway's spend and keeps the amounts
    Given a person's requests through the gateway were billed on two traces
    When one of the traces is deleted forever
    Then the spend rows and events of that trace hold no end user ID, label or metadata
    And the rows of the other trace keep them
    And every amount, token count and budget total is the same as before

  @integration
  Scenario: Erasing the gateway's spend a second time changes nothing
    Given the gateway's spend of a trace was already erased
    When the same chunk is delivered again
    Then no row, event or total changes

  @integration
  Scenario: Replaying the gateway's spend does not bring an erased end user back
    Given the gateway's spend of a trace was already erased
    When the spend projection reads or refolds one of its requests again
    Then the row keeps its amount and holds no end user ID

  @integration
  Scenario: The erasure sweep clears the end user from the spend of a call that closed later
    Given a voice call was open when its trace was deleted forever
    When the call has been closed for an hour and the erasure sweep runs
    Then the spend it billed after the erasure holds no end user ID
    And its amounts are unchanged

  @unit
  Scenario: A sweep that was cut short still evicts the cached spend of a closed call
    Given the sweep stopped waiting for ClickHouse before the call's row was cleared
    And the row has been cleared since
    When the next sweep runs
    Then the call's cached spend is evicted, so no end user is written back from it

  @unit
  Scenario: A sweep goes on past a project whose spend is still being deleted
    Given closed calls of two projects, and a delete of the first one's spend that still runs
    When the sweep runs
    Then the second project's spend is cleared and old records of erased calls are deleted
    And the sweep then says the delete still runs, or fails when another project's spend failed

  @unit
  Scenario: A voice call that settles after its trace was deleted names no end user
    Given a voice call was open when its trace was deleted forever
    And its end user has their own budget
    When the call reports usage and then settles
    Then each event that webhook deliveries are built from holds its amount and no end user, labels or metadata
    And that budget and the project's budget are each debited once

  @unit
  Scenario: A request that ends after its trace was deleted keeps its cost and not its end user
    Given a trace was deleted forever while one of its gateway requests was running
    When the request ends
    Then its cost is recorded
    And no row or event of it holds the end user, labels or metadata

  @unit
  Scenario: A late request still counts once against its end user's own budget
    Given a trace was deleted forever while one of its gateway requests was running
    And its end user has their own budget
    When the request's outcome is delivered twice
    Then that budget and the project's budget are each debited once

  @unit
  Scenario: Spend still queued when its trace was deleted is stored without its end user
    Given a request was recorded before its trace was deleted forever
    When its row is written after the deletion
    Then the row holds its cost and no end user, labels or metadata

  # ── Webhook deliveries ──────────────────────────────────────────────────

  @integration
  Scenario: The erasure job clears the end user from webhook deliveries
    Given webhook deliveries of an erased trace and of other traces of the same person
    And some were sent, some were refused by the receiver and some wait in a batch
    When the erasure job runs
    Then no kept delivery, event or receiver answer of the erased trace holds the end user, labels or metadata
    And the deliveries of the person's other traces and of other projects are unchanged
    And running the job again changes nothing

  @integration
  Scenario: A webhook delivery not sent yet goes out without the end user of its erased trace
    Given a webhook delivery of a trace is queued or waits for a retry
    When the trace is erased before it is sent
    Then the delivery still goes out with the same event id, trace id, usage and cost
    And it holds no end user, labels or metadata

  @unit
  Scenario: The erasure waits for a webhook delivery that is being sent
    Given a webhook delivery of an erased trace is being sent
    When the erasure job reaches it
    Then the job is retried until the send is over
    And only then is the webhook part recorded as erased

  @unit
  Scenario: A webhook delivery that arrives after its trace was deleted holds no end user
    Given a trace was deleted forever
    When a spend event or an OCSF event of that trace reaches webhook afterwards
    Then the delivery is kept and sent without the end user, labels, metadata or actor
    And its ids, usage and cost are unchanged
    And a delivery of the same trace id in another project is unchanged

  @unit
  Scenario: A webhook delivery handled after the erasure finished leaves no end user behind
    Given a webhook delivery event of a trace was queued before the trace was deleted
    When it is handled after the webhook part of the erasure finished
    Then the delivery goes out without the end user, labels and metadata
    And the request's stored state, its queued rows and its events hold none of them

  @unit
  Scenario: The erasure job clears the person from queued OCSF pushes
    Given OCSF events of an erased trace and of other traces wait to be pushed to a SIEM endpoint
    When the erasure job runs
    Then no kept push of the erased trace holds its actor or end user
    And its trace id and cost stay, and the pushes of other traces and projects are unchanged
    And running the job again changes nothing

  @unit
  Scenario: An OCSF event that arrives after its trace was deleted is not written or pushed
    Given a trace was deleted forever
    When governance is about to write an OCSF event of that trace
    Then the event is neither stored nor queued for a SIEM endpoint
    And the other events of the same batch are stored and queued

  # ── Simulation runs and coding-agent sessions ───────────────────────────

  @integration
  Scenario: A simulation run keeps the turns of its remaining traces
    Given a simulation run with two traces
    When one of them is archived or deleted
    Then the run is still listed with its status, scores and costs
    And the turns of the removed trace are not shown
    And text that cannot be tied to one trace is not shown

  @integration
  Scenario: A simulation run is hidden once all its traces are removed
    Given a simulation run with two traces
    When both are archived or deleted
    Then no Simulations page, summary or export shows the run
    And opening it by id finds nothing

  @integration
  Scenario: A restored trace brings its simulation run back
    Given a simulation run hidden because its traces were archived
    When the traces are restored
    Then the run shows all its turns and its reasoning again

  @integration
  Scenario: A hidden simulation run still counts as usage
    Given a simulation run hidden because its traces were removed
    When usage is counted
    Then the run is included

  @integration
  Scenario: A page of simulation runs stays full when runs are hidden
    Given more simulation runs than fit on one page
    And some of the newest are hidden
    When the first page is read
    Then it holds a full page of visible runs
    And the next page continues without gaps or repeats

  @integration
  Scenario: A simulation run that names no trace is untouched
    Given a simulation run with no trace ids
    When other traces in the project are removed
    Then the run is shown unchanged

  @integration
  Scenario: The recording of a run with a removed trace does not play
    Given a voice run with a recording
    When one of its traces is archived or deleted
    Then the recording is reported as unavailable

  @integration
  Scenario: A coding-agent session keeps the turns of its remaining traces
    Given a coding-agent session with two traces
    When one of them is archived or deleted
    Then the session is still listed with its tokens and costs
    And the events of the removed trace are not shown
    And its title and other content that cannot be tied to one trace are not shown

  @integration
  Scenario: A coding-agent session is hidden once all its traces are removed
    Given a coding-agent session with two traces
    When both are archived or deleted
    Then the session is not listed
    And opening it by id finds nothing

  @integration
  Scenario: A restored trace brings its coding-agent session back
    Given a coding-agent session hidden because its traces were archived
    When the traces are restored
    Then the session shows its title and all its events again

  @integration
  Scenario: A page of coding-agent sessions stays full when sessions are hidden
    Given more coding-agent sessions than fit on one page
    And some of the newest are hidden
    When the first page is read
    Then it holds a full page of visible sessions

  @integration
  Scenario: Session costs still count hidden sessions
    Given a coding-agent session hidden because its traces were removed
    When usage totals and pull-request costs are read
    Then its tokens and costs are included
    And its title is not shown

  # ── Billing ─────────────────────────────────────────────────────────────

  @integration
  Scenario: Removed traces stay on usage and the invoice
    Given a project that ingested 10 traces this month
    When Ana archives 3 of them and deletes 2 forever (GDPR)
    Then the month's billed events still count all 10 traces

  @integration
  Scenario: Spend totals keep a removed trace's cost but never show the trace
    Given a trace that cost 0.40 USD under a virtual key in "support-agent"
    When Ana archives it
    Then the spend total for that key still counts its 0.40 USD
    And the spend detail no longer lists the trace

  @integration
  Scenario: LangWatch SQL spend totals keep an archived trace's cost without naming the trace
    Given a gateway request that cost 0.40 USD for a trace in "support-agent"
    When Ana archives the trace
    Then a LangWatch SQL sum of the project's request spend still counts its 0.40 USD
    And the request's row no longer names the archived trace

  @integration
  Scenario: A cost chart keeps an archived trace's cost but lists no archived trace
    Given two traces in "support-agent" that cost 0.25 USD and 0.40 USD
    When Ana archives the 0.40 USD trace
    Then the project's total cost chart still shows 0.65 USD
    And a chart counting the project's traces counts only the other one

  @integration
  Scenario: A cost chart grouped by user still counts an archived trace's cost
    Given two traces in "support-agent" for user "u-1" that cost 0.25 USD and 0.40 USD
    When Ana archives the 0.40 USD trace
    Then the cost chart grouped by user shows 0.65 USD for "u-1"

  @integration
  Scenario: A trace deleted forever leaves the grouped cost chart but stays in the total
    Given two traces in "support-agent" for user "u-1" that cost 0.25 USD and 0.40 USD
    When Ana deletes the 0.40 USD trace forever (GDPR)
    Then the cost chart grouped by user shows 0.25 USD for "u-1" at once
    And it still does after the trace's rows are erased
    And the project's total cost chart still shows 0.65 USD

  @unit
  Scenario: A read that lists or names traces cannot keep archived traces
    When a read whose output holds a trace id, a trace's content or a count of traces asks for the fence that keeps archived traces
    Then the reader refuses it before it reaches ClickHouse

  @integration
  Scenario: Every remove dialog says removed traces stay on usage and the invoice
    When the archive dialog, the Delete forever (GDPR) dialog or the Data deletion page is shown
    Then it says "These traces stay on your usage and invoice. They were billed when they arrived."

  # ── What a finished erasure left behind ─────────────────────────────────

  @unit
  Scenario: Rows left behind by a finished erasure are counted and nothing is filed unless asked
    Given a finished erasure request of two traces, one of which has rows again
    When staff check the organization's finished erasures
    Then the answer names the project, the one trace, its rows and the request that deleted it
    And no erasure request is filed

  @unit
  Scenario: Repeating a finished erasure files its leftover traces as a new request
    Given a finished erasure request of two traces, one of which has rows again
    When staff repeat the organization's finished erasures
    Then a new request of the same requester names that trace only and the request it repeats
    And asked for every trace, the new request names both

  @unit
  Scenario: Two people who repeat the same finished erasure file one request
    Given a finished erasure request with a trace that has rows again
    When two people repeat it at the same time
    Then both are answered the same new request
    And filing it a second time changes neither its status nor its record

  @unit
  Scenario: An erasure that is running or failed is not repeated
    Given traces of a running and of a failed erasure request, with rows left
    When staff repeat the organization's finished erasures
    Then none of them is counted and no erasure request is filed

  @unit
  Scenario: A check of finished erasures goes on where the previous answer stopped
    Given a project with more erased traces than one request may name
    When staff check them and then ask again with the cursor of the answer
    Then each trace is checked once and the last answer carries no cursor

  @integration
  Scenario: Rows stored after an erasure finished are found and erased by repeating it
    Given a finished erasure request whose trace was stored again
    When staff check the organization's finished erasures and then repeat them
    Then the check counts the trace's rows in trace's tables and its events
    And after the repeat finishes, no row of the trace is left

  # ── Failed erasures, for staff ──────────────────────────────────────────

  @integration
  Scenario: Staff find a failed request and retry it
    Given an erasure request that reads failed because evaluation gave up
    When staff list the organization's failed requests and retry it
    Then the list names the project, evaluation and one failed part, with no error text or trace ID
    And only evaluation is asked again, and the request reads done and is no longer listed

  @integration
  Scenario: Failed requests are listed oldest first
    Given two erasure requests of the organization that read failed
    When staff list the organization's failed requests
    Then the one filed first comes first

  @unit
  Scenario: A request whose marking stopped is listed as failed without a module
    Given a failed request whose traces were not all marked
    When staff list the organization's failed requests
    Then its project says that marking stopped, and names no module

  @unit
  Scenario: Staff cannot retry a request the organization does not have
    When staff retry a request ID of another organization
    Then it is refused as not found and no retry is recorded

  # ── What a member sees ──────────────────────────────────────────────────

  @integration
  Scenario: A member sees the remove actions greyed out with who can do it
    Given Ben opens the More actions menu of a trace
    Then Archive trace and Delete forever (GDPR) are disabled
    And a line says only project admins can remove traces

  @integration
  Scenario: A member's Data deletion page asks them to ask an admin
    When Ben opens Settings, Data deletion
    Then the page says only project admins can delete a person's data
    And no request history is shown
