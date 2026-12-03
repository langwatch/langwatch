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
  Scenario: Projects the requester cannot remove traces from are left out
    Given Ana is an Admin of "support-agent" but only a Member of "triage"
    When Ana deletes the data of user ID "cust_8812" forever (GDPR)
    Then only the traces in "support-agent" are hidden

  @integration
  Scenario: A requester who can remove traces in no project is refused
    Given Ben is a Member of every project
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
