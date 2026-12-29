Feature: An online evaluation judges the traces that already exist, from a date on
  Behind release_online_evaluations_editor, a member picks a start date on an evaluation's details
  page and sees how many stored traces match and what judging them costs. After they confirm, a
  background job walks the traces from the newest to the oldest, one page at a time, and sends the
  ones with no result from this evaluator version to the judge. The job keeps its place in
  Postgres, so a deploy continues it, and it runs below live traffic. It stops at the amount the
  member confirmed, at a spent blocking budget, after a run of errors, or when they stop it.
  Backfilled results are recorded with the origin backfill: they alert no one, are not billed as
  events and leave the daily cap alone. ADR-277
  (dev/docs/adr/277-online-evaluation-backfill.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a trace-level online evaluation with a query and an LLM judge, saved today

  # --- Which evaluations and dates ---

  @unit
  Scenario: Trace-level and conversation-level evaluations with a query can be backfilled
    Given a trace-level evaluation and a conversation-level evaluation, each with a query
    When a member asks whether each can be backfilled
    Then both can

  @unit
  Scenario: An evaluation the backfill cannot count is refused with its reason
    Given evaluations that are turned off, at batch level, without a query, or after another one
    When a member asks whether each can be backfilled
    Then each is refused with its own reason
    And starting a backfill of it is refused with the same reason

  @unit
  Scenario: PII detection is backfilled only once its price is accepted
    Given PII detection that is on, in an organization where no admin accepted the price of PII checks
    When a member asks to backfill it, previews it or starts it
    Then it is refused with "pii_price_not_accepted" and no stored trace is judged
    And it can be backfilled once the price is accepted, or where its checks are free or licensed

  @unit
  Scenario: PII detection is backfilled where staff set who pays for its checks
    Given an organization whose admins accepted no price, and whose PII checks staff charge or keep free up to an amount a month
    When a member previews or starts a backfill of PII detection
    Then it is not refused

  @unit
  Scenario: The monthly maximum for PII checks stops a backfill
    Given a running backfill of PII detection in an organization that reached its monthly maximum for PII checks
    When the next trace is checked
    Then its text is not sent to the model and it is not billed
    And the backfill stops and names the monthly maximum, so the other waiting traces are not checked

  @unit
  Scenario: A backfill starts at the oldest trace the project still keeps
    Given a project that keeps traces for 30 days
    When a member asks for a backfill from 60 days ago
    Then the backfill starts 30 days ago

  @unit
  Scenario: A backfill leaves the traces of the last minutes to the live evaluation
    When a member previews a backfill
    Then it ends 10 minutes before now
    And at conversation level it ends before the time a conversation needs to be over

  @unit
  Scenario: Without the flag no backfill is previewed, started or run
    Given release_online_evaluations_editor is off for the project
    When a member previews or starts a backfill
    Then it is refused
    And a backfill that was running stops, and says it is turned off for the project

  # --- The preview ---

  @unit
  Scenario: The preview counts exactly when few traces are in the range
    Given 1,200 stored traces since the date, of which 300 match and 40 have a result
    When a member previews a backfill
    Then it says 260 traces will be judged and 40 already have a result
    And the count is exact

  @unit
  Scenario: The preview counts from a sample when many traces are in the range
    Given 120,000 stored traces since the date, and a quarter of a sample of them matches
    When a member previews a backfill
    Then it says about 30,000 traces will be judged

  @unit
  Scenario: A sample with few matches gives an upper bound, not an estimate
    Given 120,000 stored traces since the date, and none of a sample of them matches
    When a member previews a backfill
    Then it says fewer than 200 of the 120,000 traces will be judged
    And it says none already has a result

  @unit
  Scenario: The preview counts past a million stored traces
    Given 1,200,000 stored traces since the date, of which the newest 1,000,000 have a result
    When a member previews a backfill
    Then it says 100,000 traces will be judged, the most one backfill judges
    And it says the date range holds more than that

  @unit
  Scenario: Traces a guardrail blocked before an answer are not judged
    Given matching traces of which some were blocked by a guardrail and have no output
    When a member previews and starts a trace-level backfill
    Then those are neither counted nor sent, as for arriving traces
    And a conversation-level backfill still judges their conversation

  @unit
  Scenario: A preview draws on its own limit and says so in its own words
    Given a running backfill used up the queries it may run in a minute
    When a member previews a backfill
    Then the preview is counted against a limit of its own
    And a preview past that limit is refused as counted too often, to try again in a minute

  @unit
  Scenario: The preview prices the traces at what the evaluation cost per judged trace
    Given the evaluation's recent results cost 0.002 USD each on average
    When a member previews a backfill of 1,000 traces
    Then the estimate is 2 USD

  @unit
  Scenario: The preview prices a Decision model by each question it asks
    Given no recent result recorded a cost and the evaluation runs on a Decision model
    When a member previews a backfill
    Then the estimate is asked with the verdict, each question in its own words and the reasons

  @unit
  Scenario: The preview has no price for a judge with no recorded and no known cost
    Given no recent result recorded a cost and the judge's model has no known price
    When a member previews a backfill
    Then the cost is unknown
    And starting it needs an amount to stop at

  @unit
  Scenario: The preview says when most traces have a good result from an earlier version
    Given most matching traces have a good result from the evaluator version before this one
    When a member previews a backfill
    Then it says they are judged again because the evaluation changed

  @unit
  Scenario: A trace the evaluation's sample rate leaves out is not counted
    Given the evaluation judges 10 percent of its matching traces
    When a member previews a backfill
    Then the traces the sample rate leaves out are not counted

  @unit
  Scenario: The preview counts and prices only traces that meet the evaluation's own conditions
    Given an evaluation that keeps a condition its runs check after the query
    And 100 stored traces match the query and one in four meets the condition
    When a member previews a backfill
    Then it says 25 traces will be judged, and the cost is for those 25
    And an evaluation whose query decides alone counts all 100

  @unit
  Scenario: Only traces that meet the conditions count as judged again
    Given an evaluation that keeps a condition one in four of 100 matching traces meets
    And the version before this one judged only the traces that do not meet it
    When a member previews a backfill
    Then it does not say they are judged again
    And it does once that version judged the traces that meet it

  @unit
  Scenario: The conditions are checked on a share of many matches and scaled
    Given 1,000 matching traces since the date, of which half meet the kept condition
    When a member previews a backfill
    Then 200 of them are checked, spread evenly over the date range
    And it says about 500 traces will be judged
    And each check is told when its trace occurred, so it does not look that up first

  @unit
  Scenario: A backfill judges the traces its preview counted
    Given an evaluation that keeps a condition on the trace's origin, or on its labels
    And 8 stored traces match the query and 2 of them meet the condition
    When a member previews a backfill and starts it
    Then it says 2 traces will be judged
    And the runs of those same 2 traces judge, and the others are left out

  @unit
  Scenario: The preview is refused when a kept condition reads a restricted attribute
    Given an evaluation that keeps a condition on an attribute a rule restricts from the member
    When the member previews a backfill
    Then it is refused as withheld attribute values and no trace is checked
    And while the privacy rules cannot be read it is refused for now, and may be tried again
    And a member the rule does not hold back is told how many traces will be judged

  @unit
  Scenario: The preview of an evaluation with only its query counts every match
    Given an evaluation whose only stored condition is the mark a save adds beside its query
    When a member previews a backfill
    Then every match is counted

  @unit
  Scenario: The preview counts nothing for conditions stored in a shape no run reads
    Given an evaluation whose stored conditions are not a list
    When a member previews a backfill
    Then it says no trace will be judged, as its runs would judge none

  @unit
  Scenario: A count gives up on conditions that take too long to check
    Given the reads that check the kept conditions do not answer
    When a preview or a cost estimate counts the matches that meet them
    Then it is refused as too slow once 30 seconds pass

  # --- Starting and stopping ---

  @unit
  Scenario: One backfill runs per evaluation at a time
    Given a backfill of the evaluation is running
    When a member starts another
    Then it is refused, and the running one goes on

  @unit
  Scenario: A backfill that pays a judge needs an amount to stop at
    When a member starts a backfill of an LLM judge without an amount
    Then it is refused
    And a backfill of an evaluation that reads its result from the query needs none

  @unit
  Scenario: A backfill is not started once its evaluation changed since the preview
    Given a member previewed a backfill
    When the evaluation is edited or gets a new evaluator version, and the member starts it
    Then it is refused as changed, and nothing runs

  @unit
  Scenario: Stopping a backfill drops the traces still waiting
    Given a running backfill with sent traces not judged yet
    When a member stops it
    Then no waiting trace reaches the judge
    And the backfill says a member stopped it
    And the traces it dropped are not counted as skipped

  @integration
  Scenario: The memory and Postgres backfill stores answer alike
    Given a running backfill of an evaluation
    When a second one is created, traces settle and the first one stops
    Then the second is refused, the counts and the spend add up, and a new one can start after

  # --- The job ---

  @unit
  Scenario: The job walks the traces from the newest to the oldest, one page at a time
    Given stored traces on three days
    When the job runs
    Then it reads the last day's traces first, in pages of 500
    And it waits a second between two pages
    And it is done once it passed the start date and every sent trace settled

  @unit
  Scenario: Only traces with no result from this version are sent
    Given matching traces with a result, with an error, with a result of an earlier version and with none
    When the job reads their page
    Then the traces with an error, with an earlier version's result and with none are sent
    And the trace with a result is counted as already judged

  @integration
  Scenario: The results already recorded are read per trace at their latest revision
    Given stored results of several versions and outcomes on the traces of a page
    When the job asks which of them are judged
    Then a processed result and the evaluator's own skip at this version count as judged
    And an error, another version's result and a skip by what kept it from running do not

  @unit
  Scenario: A trace whose query needs its variables is sent with them
    Given an evaluation whose query runs in the micro-batch
    When the job reads a page with a matching trace
    Then the trace is sent with the variables its row selected

  @unit
  Scenario: A conversation is judged once, on its last trace
    Given a conversation-level evaluation and a conversation of three stored traces
    When the job reads their page
    Then one item is sent, on the last trace, with the conversation's id

  @unit
  Scenario: A conversation spread over days is matched once, on its last trace
    Given a conversation-level evaluation and a conversation with a trace every two days
    When the job reads the pages of those days
    Then the conversation matches once and one item is sent, on its last trace

  @unit
  Scenario: The next page waits until the judge caught up
    Given 100 sent traces are not judged yet
    When the job runs
    Then it reads no page

  @unit
  Scenario: A job that a deploy cut goes on where it stood
    Given a page was sent and the process stopped before its place was saved
    When the job runs again
    Then the same page is read and sent again under the same ids, so no trace is judged twice

  @unit
  Scenario: A sent trace that reaches the judge after its backfill is done is still judged
    Given a backfill that is done, and a trace it sent that still waits
    When the trace reaches the judge
    Then it is judged and counted

  @unit
  Scenario: A late trace of a done backfill still stops it
    Given a done backfill with sent traces that still wait
    When one spends the amount, meets a spent blocking budget or is the 50th error in a row
    Then the backfill reads as stopped, with that reason
    And the traces that still wait are not judged

  @unit
  Scenario: A backfill at the row limit stops and says so
    Given a backfill that sent 100,000 traces
    When the job runs
    Then it reads no page more
    And once the sent traces settled it is done, and says it reached the limit

  @unit
  Scenario: A later backfill goes on past the traces judged before
    Given a backfill that checked over 1,000,000 traces, all judged before, and older ones left
    When the job runs
    Then the older ones are read and sent

  @unit
  Scenario: Traces that never settle do not hold a backfill open
    Given every page was read and nothing settled for 45 minutes
    When the job runs
    Then the backfill is done

  @unit
  Scenario: A backfill that reads and settles nothing for 45 minutes stops
    Given a backfill with traces left to read, and nothing read or settled for 45 minutes
    When the job runs
    Then the backfill stops, and says that nothing moved

  @unit
  Scenario: A backfill goes on after a rollback of over 45 minutes
    Given a running backfill that no worker ran for three hours
    When a worker that can run it comes up
    Then the backfill goes on where it stood
    And it stops as stalled only once that worker moved nothing for 45 minutes

  @unit
  Scenario: A backfill's queries never take a live evaluation's
    Given the queries a minute a backfill may run are used up
    When a live evaluation reads its micro-batch
    Then it is not refused

  @unit
  Scenario: A backfill stops when its evaluation changes
    Given a running backfill
    When the evaluation is edited, turned off, deleted or gets a new evaluator version
    Then the backfill stops and says why
    And no waiting trace reaches the judge

  @unit
  Scenario: A read the project's query limit refuses keeps the job's place
    Given the queries a minute a backfill may run are used up
    When the job runs
    Then the backfill stays running where it stood, for the next minute

  @unit
  Scenario: The clock sends one run per running backfill
    Given two running backfills and one that is done
    When the clock ticks
    Then one run is sent for each running backfill

  # --- What it spends ---

  @unit
  Scenario: A backfill stops at the amount the member confirmed
    Given a backfill with an amount of 5 USD that has spent 5 USD
    When a waiting trace reaches the judge
    Then it is not judged
    And the backfill says it reached the amount

  @unit
  Scenario: A paid judge call without a valid verdict counts toward the amount
    Given a judge that answers without a valid verdict, at a cost
    When a backfilled trace is judged
    Then the trace counts as failed and its cost as spent
    And the backfill stops once such calls reached the amount

  @unit
  Scenario: A paid judge call that leaves no result counts toward the amount
    Given a judge that answered at a cost, and a result that cannot be recorded
    When the trace is tried again, recorded as an error or found deleted
    Then the cost of that call is in the backfill's spend, once
    And a trace that is tried again and judged pays, and counts, its second call too

  @unit
  Scenario: A spent blocking budget stops a backfill for good and is named
    Given a blocking budget of the project's organisation is spent
    When a waiting trace reaches the judge
    Then it is not judged
    And the backfill stops and names the budget

  @unit
  Scenario: A budget raised a moment ago does not stop a backfill
    Given the last reading of a blocking budget says it is spent, and it was raised since
    When a waiting trace reaches the judge
    Then the budget is read again and the trace is judged

  @unit
  Scenario: A budget that cannot be read does not stop a backfill
    Given the budget ledger does not answer, or answers only its last reading, a spent budget
    When a waiting trace reaches the judge
    Then it is judged

  @unit
  Scenario: A backfilled trace is charged but leaves the daily cap alone
    Given an evaluation with a daily cap that is spent
    When a backfilled trace reaches the judge
    Then it is judged, and its cost is recorded without a cap day

  # --- Beside the live evaluation ---

  @unit
  Scenario: A backfilled result carries the origin backfill
    When a backfilled trace is judged
    Then its result is recorded with the origin backfill, at the trace's own time

  @unit
  Scenario: Backfill errors never pause the live evaluation
    Given every backfilled trace errors
    When they settle
    Then none counts toward the error rate that pauses the evaluation
    And the backfill stops after 50 errors in a row, with the last error

  @unit
  Scenario: A backfill waits in four groups of the queue and a live trace in its own
    Given 1,000 backfilled traces of one backfill
    When they are queued
    Then they wait in four groups
    And one that is tried again waits in the same group as before
    And a live trace waits in its own group

  @unit
  Scenario: A backfilled trace that cannot be read holds up no other
    Given a backfilled trace whose run fails before it reaches the judge
    When it reaches the front of its queue group
    Then it leaves the group and is sent again on its own, a little later
    And after 8 tries it counts as failed, with an error result
    And a live trace that fails the same way is still left to its own queue group

  @integration
  Scenario: New traces are judged as fast while a backfill runs
    Given a queue holding many backfilled traces
    When new traces arrive
    Then each is judged without waiting for the backfilled ones
    And a backfilled trace waiting to be tried again holds up no other

  # --- What a member sees ---

  @unit
  Scenario: The spend of a backfill is hidden from a member who cannot see costs
    Given a member without the permission to see costs
    When they read a backfill's progress
    Then the counts are shown and the amounts are not
