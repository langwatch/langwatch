Feature: A dataset trigger on a query appends the columns its query selects

  Behind release_online_evaluations_editor, an "Add to dataset" trigger whose rows query states no
  trace mapping appends one row per match made of what the query selects. Settlement reads the
  statement once per matched trace, as the project, restricted to that trace. On an evaluations
  query the row also carries the evaluation's {{variables}}, read from its inputs through
  EvaluationApi, never from the table. A sample rate keeps a share of matches, chosen by a hash of
  the trace id before the match is recorded, so a busy trigger spreads its rows over the day.
  A trigger with a trace mapping keeps working as before. Design: the online evaluations
  makeover, phase 4, delivery 4.11.

  Rule: What the query selects is what lands

    @unit
    Scenario: A traces query with no mapping appends the selected columns of the matched trace
      Given a dataset trigger with "SELECT TraceId, CapturedInput, TotalCost FROM traces WHERE TotalCost > 1" and no mapping
      When a matched trace is dispatched to the dataset
      Then the statement is read as the project for that trace only
      And the appended row holds TraceId, CapturedInput and TotalCost from that read

    @unit
    Scenario: A saved automation keeps writing its rows in a project that restricts tool calls
      Given a dataset trigger whose query selects tool calls, in a project that restricts them
      When a matched trace is dispatched to the dataset
      Then the appended row holds the selected columns, as it does without the restriction

    @unit
    Scenario: An evaluations query adds the evaluation's variables from its inputs
      Given a dataset trigger with "SELECT TraceId, Passed, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0" and no mapping
      And the failing result of monitor_1 on the trace was judged on the variables input and output
      When the matched trace is dispatched to the dataset
      Then the appended row holds TraceId, Passed and Reason from the read
      And it holds input and output from the evaluation's inputs read through EvaluationApi

    @unit
    Scenario: Each row of an evaluations query carries its own evaluation's variables
      Given a dataset trigger with "SELECT TraceId, EvaluatorId, Passed FROM evaluations WHERE Passed = 0" and no mapping
      And failing results of monitor_1 and monitor_2 on the same trace
      When the matched trace is dispatched to the dataset
      Then each appended row holds the variables of the result its selected columns agree with
      And no selected EvaluationId is needed for that

    @unit
    Scenario: An evaluations query reads only online and guardrail results
      Given a dataset trigger on an evaluations rows query
      When the matched trace's rows are read
      Then the statement runs with "(Origin = 'online' OR IsGuardrail = 1)" added to its WHERE
      And a backfill or audit result never becomes a dataset row

    @unit
    Scenario: A trace the read does not return yet still lands with its id
      Given a dataset trigger on a traces query with no mapping
      When the read returns no row for the matched trace
      Then the appended row holds only the trace id

    @unit
    Scenario: A read cut short by its byte ceiling appends nothing
      Given a dataset trigger on a traces query with no mapping
      When the read of the matched trace drops rows past its byte ceiling
      Then the dispatch fails as not retryable, saying the selected rows are too large
      And no row is appended, so the dataset never holds part of the match

    @unit
    Scenario: A selected id column does not replace the row's identity
      Given a dataset trigger on a traces query that selects a column named id
      When a matched trace is dispatched to the dataset
      Then the appended row keeps the identity of its trigger, trace and position

    @unit
    Scenario: A read past the project's query limit is retried
      Given a dataset trigger on a traces query with no mapping
      When the read is refused for the project's per-minute query limit
      Then the dispatch fails as retryable and nothing is appended

    @unit
    Scenario: A trigger with a trace mapping keeps its mapping
      Given a dataset trigger with a query and a trace mapping of input to the trace input
      When a matched trace is dispatched to the dataset
      Then the row is built from the mapping and the statement is not read

    @unit
    Scenario: A mapped column takes a value of the evaluation result that matched
      Given a dataset trigger on evaluations whose mapping fills notes from the result's reason, question from its variable input and trace from the trace id
      When a trace with two failing results is dispatched to the dataset
      Then a row is added per result, with that result's reason and input and the trace's id

    @unit
    Scenario: Columns read only off the matched result need no trace
      Given a dataset trigger on evaluations whose mapping fills notes from the result's reason and trace from the trace id
      When the matched trace can no longer be read
      Then the row still holds the result's reason and the trace's id

    @unit
    Scenario: A mapped value the matched result does not hold leaves its column empty
      Given a dataset trigger on evaluations whose mapping fills notes from a variable the evaluation no longer has
      When a matched trace is dispatched to the dataset
      Then the row is added with notes empty

  Rule: A follow-up's columns leave out what a privacy rule hides

    @unit
    Scenario: A mapped trace field hidden by a privacy rule leaves its column empty
      Given an online evaluation's follow-up maps the trace's output, a restricted attribute and the trace id
      And the project hides trace output and that attribute
      When a matched trace is dispatched to the dataset
      Then the row holds the trace id, with the output and the attribute's column empty
      And a column with all of the trace's metadata keeps the rest, with the attribute's value empty

    @unit
    Scenario: An Add to dataset follow-up is saved and switched on while trace output is hidden
      Given a project that hides trace output
      And the editor writes "SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0"
      When the follow-up is saved, described and switched on
      Then nothing is refused and the stored statement keeps its columns

    @unit
    Scenario: A query of the member's own that reads hidden output is still refused
      Given a project that hides trace output
      When an automation, or a follow-up that filters on the reason or picks its own columns, is saved
      Then it is refused with code trigger_query_invalid

    @unit
    Scenario: A follow-up's row is added without the reason while trace output is hidden
      Given an online evaluation's follow-up on the statement the editor writes
      When a matched trace is dispatched to the dataset of a project that hides trace output
      Then the row holds the result's other values and no reason
      And the follow-up is not paused

    @unit
    Scenario: A follow-up saved with no mapping leaves restricted variables empty too
      Given a dataset action with no mapping
      When a matched trace is dispatched to the dataset
      Then a follow-up's row is read with the restricted variables empty
      And an automation's row is read as before

    @unit
    Scenario: The evaluation's variables stay empty in a mapping when trace content is restricted
      Given a mapping fills columns from the matched result and from the evaluation's variables
      When the project hides trace output, or restricts an attribute
      Then the row holds the matched result, with the variables' columns empty

    @unit
    Scenario: The editor learns what a privacy rule leaves out of a follow-up's columns
      Given a project that hides trace input or output, or restricts an attribute
      When the follow-up's editor asks what the privacy rules keep out
      Then the answer says the evaluation's variables stay empty
      And it says whether the trace's input and its output do
      And in a project with no such rule it says all are filled

  Rule: A sample rate keeps a stable share of matches

    @unit
    Scenario: A sampled-out trace records no match
      Given a dataset trigger with a sample rate of 0.25
      When traces settle that the trigger matches
      Then a match is recorded only for traces whose id hashes under 0.25
      And the same trace id is kept or dropped the same way every time

    @unit
    Scenario: The micro-batch applies the sample rate before it records a match
      Given a micro-batch dataset trigger with a sample rate of 0.5
      When its pass matches two traces, one hashing under 0.5 and one over
      Then only the trace under 0.5 is recorded

    @unit
    Scenario: A result matched on an evaluations query is sampled by its trace id
      Given a dataset trigger on evaluations with a sample rate of 0.5
      When failing results land on a trace hashing under 0.5 and on one over
      Then only the trace under 0.5 records a match

  Rule: A row the privacy settings refuse pauses its automation and says so

    @unit
    Scenario: A dataset row whose query reads hidden text pauses the automation
      Given a dataset trigger whose rows query selects trace output
      And the privacy settings hide trace output from the project's own runs
      When a matched trace's row is refused
      Then the row is tried again rather than dropped
      And the automation is paused once it is refused again half a minute later or more

    @unit
    Scenario: A dataset row that is read starts the count of refusals over
      Given a dataset trigger whose row was refused once
      When a later row is read and the next one is refused
      Then that refusal is the first one again, and the automation stays on

    @unit
    Scenario: A dataset row waits while the privacy policy cannot be read
      Given a dataset trigger whose rows query selects trace output
      When the privacy policy cannot be read more times than the row has delivery attempts
      Then the row waits, spends no attempt and is never given up
      And the automation is not paused

  Rule: The write path states where the row comes from

    @unit
    Scenario: A sample rate outside 0 to 1 is refused
      Given a dataset action with a sample rate of 1.5
      When its parameters are read
      Then they are refused

    @unit
    Scenario: A saved follow-up action keeps its sample rate
      Given a follow-up dataset action saved with a sample rate of 0.1
      When the save input is read
      Then the action's parameters still carry the sample rate of 0.1

    @integration
    Scenario: The REST door refuses a dataset trigger with neither a mapping nor a rows query
      Given a project with the online evaluations editor on
      When a dataset automation is created with no datasetMapping and no query
      Then it is refused with code automation_dataset_row_source_missing

    @integration
    Scenario: The REST door accepts a dataset trigger on a rows query with no mapping and a sample rate
      Given a project with the online evaluations editor on
      When a dataset automation is created with a rows query, no datasetMapping and sampleRate 0.1
      Then it is created and reads back with sampleRate 0.1 and no datasetMapping

    @integration
    Scenario: The REST door refuses an update that leaves a dataset trigger with no row source
      Given a dataset trigger with a trace mapping and one on a rows query with no mapping
      When a PATCH drops the mapping of the first, and another clears the query of the second
      Then both are refused with code automation_dataset_row_source_missing and nothing changes

    @unit
    Scenario: The drawer refuses an edit that leaves a dataset trigger with no row source
      Given a dataset trigger on a rows query with no mapping
      When the drawer saves it with the query cleared and a filter instead
      Then it is refused with code automation_dataset_row_source_missing and the query stays
