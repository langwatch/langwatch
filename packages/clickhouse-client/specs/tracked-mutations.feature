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
    Scenario: An ID that looks like a mark does not hide the delete
      Given a delete that still runs, of IDs whose text looks like a delete's mark
      When the same delete is asked for again
      Then nothing is sent

    @unit
    Scenario: An ID listed for another column is not covered
      Given a delete that still runs, of some aggregates' events for some traces
      When a delete is asked for whose aggregate has the ID of one of those traces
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

    # The replica that answers may not hold the row yet, so it is not asked whether one is left.
    @integration
    Scenario: A delete of rows stored just now is sent whatever was sent before
      Given a delete that finished, and a row it names stored by the caller since
      When the caller sends the delete for the row it stored
      Then a new delete is sent, and the call ends without waiting for it

    @integration
    Scenario: A row stored while another worker's delete runs is deleted too
      Given a delete that still runs, and a row it names stored since it was sent
      When the same delete is asked for and the first one ends
      Then one more delete is sent and the row is gone

    @unit
    Scenario: A check for rows left that takes too long counts as none for a day
      Given a delete that finished within the last day, and a server too slow to look for rows left
      When the same delete is asked for again
      Then nothing is sent

    @unit
    Scenario: A check for rows left that takes too long after a day sends the delete again
      Given a delete that finished more than a day ago, and a server too slow to look for rows left
      When the same delete is asked for again
      Then it is sent once more

    @integration
    Scenario: Several deletes are sent together and all waited for
      Given deletes on two tables
      When they are asked for in one call
      Then the call ends once the rows of both tables are gone

  Rule: A call in an API process ends before its caller gives up

    @unit
    Scenario: A delete that was held waits for its end only for the time left
      Given an API process whose organization's writes are held for 15 seconds
      When a delete is asked for that the server does not finish
      Then the call ends within 18 seconds and says the delete still runs
      And the server ran one delete

    @unit
    Scenario: Looking for an earlier delete takes from the same time
      Given an API process and a server that has no room for several statements in a row
      When a delete is asked for while its organization's writes are held
      Then the call ends within 18 seconds

    @unit
    Scenario: Asking whether deletes are done has the same limit
      Given an API process that asks whether the deletes of a request are done
      When there is no time left to wait until another replica lists them
      Then the call ends at once and says a delete may still run

  Rule: A request that stores rows again deletes the old ones once

    @integration
    Scenario: A row stored again after its request's delete stays
      Given a request sent a delete of a row, and stored the row again
      When the request asks for the delete again, while it runs and after it finished
      Then the server ran one delete and holds the new row only

    @integration
    Scenario: A request waits for the deletes it sent
      Given a request sent a delete that still runs
      When it asks whether its deletes are done
      Then it is told the delete still runs, and once it finished that nothing is left to wait for

  Rule: A delete that cannot finish is a failure, with the server's reason

    @integration
    Scenario: A delete the server fails is reported with its reason
      Given a delete the server cannot apply
      When it is asked for
      Then the call fails with the server's reason and does not say it still runs

    @unit
    Scenario: A call whose time is over does not look at the server again
      Given a delete that still runs, and a call that may wait half a second for it
      When the process is busy, so the wait between two looks ends after that time
      Then the call says that the delete still runs, and asks the server nothing more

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
    Scenario: A server its cluster lists twice is counted once
      Given a cluster whose name lists each of its two servers twice
      When the replicas that list a finished delete are counted
      Then servers are counted and not rows, so one server alone never reads as two

    @unit
    Scenario: A server of one replica is asked alone
      Given a deployment that names a cluster and a server with one replica
      When a delete is asked for
      Then only that server's own list of deletes is read

    @unit
    Scenario: A server that does not know the cluster's name is asked alone, with a warning
      Given a server of two replicas that does not know the cluster name the deployment gives
      When deletes are asked for
      Then only the answering replica's list is read
      And one warning names the cluster and the number of replicas

    @unit
    Scenario: A managed server is asked alone
      Given a managed server, which refuses the app's user a query to other replicas
      When the name its replicas go by is asked for
      Then there is none, while a self-run server goes by the name the deployment gives

    @integration
    Scenario: The app's user of a managed server deletes and waits with the rights it has
      Given the user the upgrade made for the app on a managed server
      When it asks for a delete
      Then the rows are gone and no right was missing
