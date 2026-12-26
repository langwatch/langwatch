# WHY THIS EXISTS
#
# A delete of stored rows (ALTER TABLE ... DELETE) rewrites every part it touches, which can take
# longer than the client waits for an answer. A caller that waited inside the request timed out,
# asked for the same delete again on its retry, and gave up while the server was still deleting.
#
# So the statement is sent without waiting, carries a mark the server keeps with it, and is looked
# up by that mark: after a timeout or a restart the caller finds its own statement and waits for it.
# Why: dev/docs/adr/217-archive-traces-and-erase-them-on-request.md §20.

Feature: A long delete is sent once and waited for across retries
  As a worker that deletes stored rows
  I want each delete sent once and checked until it is done
  So that one slower than the client's request timeout still finishes

  Rule: The delete outlives the request, the worker and the retry

    @integration
    Scenario: A delete slower than the client waits for finishes
      Given a delete that takes longer than the client's request timeout
      When it is asked for, and asked for again each time the answer is that it still runs
      Then the last answer is that it is done and the rows are gone
      And the server ran one delete

    @integration
    Scenario: A delete still running is not sent again by another worker
      Given a delete one worker sent that still runs
      When a new worker with no memory of it asks for the same delete
      Then it is told the delete still runs and when to ask again
      And the server holds one delete

    @unit
    Scenario: A queued job whose delete still runs waits without spending an attempt
      Given a queued job whose delete the server still runs, under any error that wraps it
      When the job is run
      Then it goes back to the queue as a planned wait with the delay the delete asked for

    @integration
    Scenario: A delete of fewer rows waits for the one that covers them
      Given a delete of two traces that still runs
      When a retry that reads one of them as gone asks to delete the other
      Then it waits for the running delete and sends none

    @integration
    Scenario: An ID that only occurs inside another ID is not covered
      Given a delete that still runs for an ID with a quote and a second ID inside its text
      When the second ID's own delete is asked for
      Then it is sent

    @integration
    Scenario: A finished delete is not sent again while its rows are gone
      Given a delete that finished
      When the same delete is asked for again
      Then nothing is sent

    @integration
    Scenario: Rows stored after a delete finished are deleted by asking again
      Given a delete that finished, and a row it names stored since
      When the same delete is asked for again
      Then a new delete is sent and the row is gone

    @integration
    Scenario: Several deletes are sent together and all waited for
      Given deletes on two tables
      When they are asked for in one call
      Then the call ends once the rows of both tables are gone

  Rule: A delete that cannot finish is a failure, with the server's reason

    @integration
    Scenario: A delete the server fails is reported with its reason
      Given a delete the server cannot apply
      When it is asked for
      Then the call fails with the server's reason and does not say it still runs

    @unit
    Scenario: A delete that runs for more than a day is a failure
      Given the server still lists a delete that was sent more than a day ago
      When it is asked for again
      Then the call fails and says how long the delete has been running

  Rule: Done means done on every replica

    @unit
    Scenario: A delete is done only when every replica finished it
      Given a server of two replicas where one replica still deletes
      When the delete is asked for
      Then the answer is that it still runs until both replicas report it done

    @unit
    Scenario: A server of one replica is asked alone
      Given a deployment that names a cluster and a server with one replica
      When a delete is asked for
      Then only that server's own list of deletes is read
