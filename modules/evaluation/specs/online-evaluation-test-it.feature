Feature: Test an unsaved online evaluation on the project's own traces
  As a LangWatch user writing an online evaluation
  I want to run my unsaved draft on a few recent traces it matches, before I save it
  So that I see its verdicts and what it costs without reporting anything or spending my daily cap

  `evaluations.testOnlineEvaluation` takes a draft: the query, the level, and the evaluator it
  runs (type, settings, engine). Behind release_online_evaluations_editor it describes the
  query (ADR-235), finds traces of the last 7 days the statement matches with a `keys` pass,
  loads their variables with a `page` pass, and runs the draft evaluator on each through the
  evaluator run path online runs take, failing answers applied (ADR-238). Each call's cost is
  written as a Cost row of type EVALUATION_TEST. Nothing is reported, no action fires, and the
  calls never count toward a monitor's daily cap. ADR-244.

  A conversation-level draft reads its statement over `conversations` the same way: each row is
  one conversation keyed by its latest trace, so the test judges a few recent conversations.

  `evaluations.previewOnlineEvaluationTest` takes the query and its level and makes the same reads,
  listing the traces a test would run on with their variables before any judge runs. A test may
  then name some of them in `traceIds` to judge only those.

  Background:
    Given a project with release_online_evaluations_editor on

  # --- Finding the traces ---

  @unit
  Scenario: A draft runs on the traces its query matches, with their variables
    Given traces of the last 7 days, two of which the draft's query matches
    When the member tests the draft
    Then a keys pass over the last 7 days lists the two matching traces
    And a page pass loads each one's variables by the names the query selects
    And the draft evaluator runs on each with those variables

  @unit
  Scenario: The word null in a trace is judged in a test as in the live run
    Given a draft of an LLM judge whose query selects the output
    When the member tests it on a trace whose output is the word null
    Then the judge reads the word as text, as it does once the draft is saved

  @unit
  Scenario: A test reads at most the number of traces it asks for, up to 50
    When the member tests a draft asking for 3 traces
    Then the keys pass asks for 3 trace ids
    And rows that repeat a trace count once, the keys read going on after the last trace id
    And a test asking for more than 50 is refused before any read

  @unit
  Scenario: Each trace read counts against the project's LangWatchQL limit
    Given a project with a per-minute LangWatchQL limit
    When the member tests a draft
    Then the keys pass and the page pass each count as one LangWatchQL query for the project
    And past the limit the test is refused as rate limited before any evaluator runs

  @unit
  Scenario: No matching traces is an empty answer, not an error
    Given no trace of the last 7 days matches the draft's query
    When the member tests the draft
    Then the answer lists no traces, costs nothing and runs no evaluator

  @unit
  Scenario: The keys and page passes read the last 7 days only
    When the member tests a draft whose stored query has no time bound
    Then both passes cut every view the statement reads at 7 days ago on its time column

  @unit
  Scenario: A test reads the range the member picks, newest first
    When the member tests the draft over the last 30 days
    Then both passes cut every view the statement reads at 30 days ago
    And the newest matches are asked for over the last day, then over the 30 days

  @unit
  Scenario: A custom range ends where the member ends it
    When the member tests the draft from 1 December to 5 December
    Then only matches between those two instants are picked, the newest first
    And the answer names those two instants as the window it read

  @unit
  Scenario: A range never reads past the project's retention
    Given a project that keeps traces for 14 days
    When the member previews the query over the last 90 days
    Then the passes start 14 days ago and the preview says the project keeps 14 days
    And a range that ended before then lists nothing and reads nothing

  @unit
  Scenario: A range longer than 90 days, or one that ends before it starts, is refused
    When the member tests the draft over such a range, or one with no end
    Then the test is refused before any read

  @unit
  Scenario: A batch draft tested over a picked range reads it as one period
    When the member tests a batch-level draft over the last 7 days
    Then its period parameters run from 7 days ago to now, not over its latest closed window

  @unit
  Scenario: A windowed pass cuts every view at its time column
    Given a statement over traces with no time bound
    When a keys pass runs with a window from a given instant
    Then the statement sent reads traces from that instant on its time column
    And the read is not refused for lacking a time range
    And a window that does not start after the epoch counts as no window

  # --- Conditions kept from an earlier setup (ADR-274) ---

  @unit
  Scenario: Test it lists and judges only the traces the kept conditions let through
    Given the query matches three traces and the draft keeps two conditions
    And one of the three meets both, checked as a live run checks them
    When the member previews and tests the draft
    Then only that trace is listed and judged
    And a named trace that does not meet them is left out of the answer

  @unit
  Scenario: Test it looks past the first matches for traces that meet the conditions
    Given the query matches 60 traces and one in ten meets the kept condition
    When the member previews 3 traces
    Then 3 traces that meet the condition are listed and the preview says more matched

  @unit
  Scenario: A preview says how many matches the kept conditions were checked on
    Given the query matches 300 traces and none of the first 200 meets the kept condition
    When the member previews the draft
    Then no trace is listed and the preview says 200 matches were checked
    And a preview that checked every match, or found enough of them, says no such count

  @unit
  Scenario: The kept conditions are checked on 200 matches at most
    Given a query that repeats a trace's row, so its pages name 301 traces
    When the member previews the draft with a kept condition none of them meets
    Then the condition is checked on 200 traces and the preview says so

  @unit
  Scenario: Conditions no run can read list nothing, and no trace is read for them
    Given a draft whose stored conditions no run can read, sent as a condition no trace meets
    When the member previews and tests the draft
    Then no trace is listed and no judge runs
    And no trace's summary, spans or events are read

  @unit
  Scenario: A batch is tested without the kept conditions, as it runs
    When the member tests a batch-level draft with kept conditions
    Then every trace of its window the query matches is judged

  @unit
  Scenario: A condition on text the member may not read lists nothing it would reveal
    Given a member who may not read captured input
    When they preview a draft with the condition input contains "order"
    Then no trace is listed

  # --- Previewing the traces before any judge runs ---

  @unit
  Scenario: A preview lists the matched traces with their variables and judges nothing
    Given traces of the last 7 days, two of which the query matches
    When the member previews the query
    Then the same keys and page passes a test makes list the two traces with their variables
    And no evaluator runs and no Cost row is written

  @unit
  Scenario: A preview reads at most the number of traces it asks for
    When the member previews a query asking for 3 traces of a project with 5 matches
    Then the preview lists 3 traces and says more matched

  @unit
  Scenario: A preview with no matching traces is an empty answer
    Given no trace of the last 7 days matches the query
    When the member previews the query
    Then the answer lists no traces and reads no page

  @unit
  Scenario: A preview of a query that cannot be saved is refused with its issues
    When the member previews a query that does not parse
    Then the preview is refused as invalid with the query's issues
    And no trace is read

  @unit
  Scenario: The flag off refuses the preview
    Given a project with release_online_evaluations_editor off
    When the member previews a query
    Then the preview is refused as unavailable and nothing is read

  @unit
  Scenario: Previewing needs the same permissions as testing
    When a member holding evaluations:view alone previews a query
    Then the door refuses them before the handler runs

  @unit
  Scenario: A test may judge only the previewed traces it names
    Given a preview that listed traces "trace-a" and "trace-b"
    When the member tests the draft on "trace-b" alone
    Then no keys pass runs and the page pass reads "trace-b" through the query
    And the draft evaluator runs on "trace-b" only

  @integration
  Scenario: A picked trace gets the verdict a live check would give it
    Given a trace with 10 times the tokens of the two days before it
    And a conversation of 12 turns over several days
    When a test and a live run read them, each over its own window
    Then both find the token spike, and both count more than 10 turns
    # Both windows come from liveWindowLeadMsOf: 3 days before a trace, 7 before a conversation.

  @unit
  Scenario: A named trace the query no longer matches is not judged
    When the member tests the draft on a trace the query does not match in the window
    Then that trace is not judged and does not appear in the answer

  @unit
  Scenario: A named trace a cut page left out is read again and judged with its texts
    Given the page of texts was cut at the hydrated-bytes ceiling
    When the member tests the draft on traces the page has no row for
    Then those traces are read again until their rows come back, and judged with their texts

  @unit
  Scenario: A named trace too large to read alone is answered as too large, not dropped
    Given a trace whose texts alone are past the hydrated-bytes ceiling
    When the member tests the draft on that trace
    Then the trace comes back as an error saying it is too large to read, and no judge runs

  # --- Running the draft ---

  @unit
  Scenario: The draft judge runs with its failing answers, as an online run does
    Given a draft whose LLM judge engine marks "false" as failing
    When the member tests it on a trace the judge answers false for
    Then that trace's result fails
    And the run is handed the draft's engine, so the TypeScript judge, the decision questions and the code engine's checks apply as on an online run

  @unit
  Scenario: Each judged trace says how long its judge took
    Given a draft judge that takes a while on each trace
    When the draft is tested
    Then each trace's answer carries the time its judge took, in milliseconds
    And a trace that was not judged carries none
    And neither does an answer no model gave: a query result, an exact check or a trace with nothing to read

  @unit
  Scenario: A provider error on one trace does not stop the others
    Given two matching traces
    And the provider fails on the first
    When the member tests the draft
    Then the first trace's result is an error naming why
    And the second trace is still judged
    And an unexpected failure answers a reference, never its raw message

  @unit
  Scenario: A test stops starting calls once its time is up
    Given a test whose 60 second budget, counted from the request, runs out before every trace is judged
    When the member tests the draft
    Then the traces not started are skipped as out of time
    And the calls still running answer as out of time and are told to stop
    And reads still running at the deadline refuse the test as too slow
    And the answer says when a call still running may write its cost after it

  # --- What a test leaves behind ---

  @unit
  Scenario: Each call's cost is a Cost row of type EVALUATION_TEST
    When the member tests a draft whose judge prices each call
    Then one EVALUATION_TEST Cost row is written per priced call, naming the trace and the member
    And the answer sums the cost of the test

  @unit
  Scenario: A member without cost:view gets the verdicts with every cost hidden
    Given a member who may test drafts but does not hold cost:view
    When the member tests a draft whose judge prices each call
    Then each trace's verdict is answered with its cost null
    And the total cost is null, while the Cost rows are still written

  @unit
  Scenario: A test reports nothing and never counts toward the daily cap
    When the member tests a draft
    Then no evaluation result is reported for any trace
    And no monitor's daily spend changes and no action fires

  @unit
  Scenario: A test says which spent budget skips the online runs
    Given a budget that covers the project and blocks is spent
    When the member tests a draft that calls a model
    Then its traces are still judged
    And the answer names the budget and when it resets, or that it never does by itself
    And a topic clustering draft is checked with both models its grouping calls
    And of two spent budgets it names the one that lasts longest

  @unit
  Scenario: A test answers without the budgets when they cannot be read or do not matter
    Given the budgets cannot be read or do not answer within 3 seconds, or the draft is a check that calls no model
    When the member tests the draft
    Then its traces are judged and the answer names no budget

  # --- Refusals ---

  @unit
  Scenario: A draft whose query cannot be saved is refused with its issues
    When the member tests a draft whose query does not parse
    Then the test is refused as invalid with the query's issues
    And no trace is read

  @unit
  Scenario: A batch-level draft is judged on the latest closed window of its schedule
    Given a batch level draft that runs every day at 00:00 UTC
    When the member tests it at 12:00 UTC
    Then its passes bind the period parameters to the day before, from 00:00 to 00:00
    And no scoping window cuts the statement's views
    And the answer names that day as the window it read

  @unit
  Scenario: A batch-level draft with no schedule reads the latest closed day
    When the member tests a batch level draft that has no schedule yet
    Then its passes bind the period parameters to the latest closed UTC day

  @unit
  Scenario: A topic clustering draft groups its window's traces into topics
    Given a batch level topic clustering draft whose latest window holds 12 traces with text
    When the member tests it, asking for 5 traces
    Then the window's 12 traces are grouped in one call, up to 100 traces
    And the grouping finds topics from scratch and keeps none for the evaluation
    And each trace answers with its topic, or Other when it fits none
    And the call's cost is written once as an EVALUATION_TEST cost row

  @unit
  Scenario: Testing one listed trace of a topic clustering draft groups the whole window
    Given a batch level topic clustering draft whose latest window holds 12 traces with text
    When the member tests one listed trace
    Then the window's 12 traces are grouped in one call
    And only that trace is answered, with its topic

  @unit
  Scenario: A listed trace past the sample's cap is still grouped with its window
    Given a batch level topic clustering draft whose latest window holds more traces than a test groups
    And a listed trace the query matches after that many
    When the member tests that listed trace
    Then the grouping keeps to its cap with the listed trace among them
    And its topic is answered

  @unit
  Scenario: A listed conversation past the sample's cap is still grouped with its window
    Given a batch level topic clustering draft over conversations, with more than a test groups
    When the member tests a listed conversation the first read did not reach
    Then the traces are read by that conversation too
    And its topic is answered

  @unit
  Scenario: A topic clustering draft with too few traces says how many it needs
    Given a batch level topic clustering draft whose latest window holds 4 traces with text
    When the member tests it
    Then each trace is skipped with "At least 10 traces with text are needed to find topics; this window had 4"

  @unit
  Scenario: A topic clustering draft whose grouping fails says why on each trace
    Given the project has no embeddings model for topic clustering
    When the member tests a batch level topic clustering draft
    Then each trace is an error that says topic clustering has no embeddings model and where to choose one

  @unit
  Scenario: A grouping that fails after spending still counts its cost
    Given the grouping spends 0.004 USD and then fails
    When the member tests a batch level topic clustering draft
    Then each trace is an error and the test's total cost is 0.004 USD
    And one EVALUATION_TEST cost row holds that cost

  @unit
  Scenario: A grouping still running at the deadline answers as out of time
    Given the grouping takes longer than the test's deadline
    When the member tests a batch level topic clustering draft
    Then each trace answers as out of time at the deadline
    And what the grouping spent is written once when it settles

  @unit
  Scenario: A conversation-level draft is judged on recent conversations its query matches
    Given conversations of the last 7 days, two of which the query over conversations matches
    When the member tests a conversation-level draft
    Then the query is described at conversation level
    And each matched conversation is judged once, keyed by its latest trace, with its variables
    And one whose latest trace is a minute old is judged too, as a test applies no end rule

  @unit
  Scenario: A conversation-level draft reads its page by the matched conversations
    Given conversations of the last 7 days the query over conversations matches
    When the member tests a conversation-level draft
    Then the keys pass also reads each matched trace's ConversationId
    And the page pass names those conversations, so it reads below the view's grouping
    And a listed conversation tested on its own names the conversation the preview listed it with
    And each judged trace in the answer names its conversation, so the panel never looks it up in a preview

  @unit
  Scenario: A conversation-level preview lists the matched conversations
    Given conversations of the last 7 days, one of which the query over conversations matches
    When the member previews the query at conversation level
    Then the query is described at conversation level
    And the conversation is listed by its latest trace with its variables, and nothing is judged

  @unit
  Scenario: A preview with no level reads at trace level
    When the member previews a query without naming a level
    Then the query is described at trace level

  @unit
  Scenario: A query that does not select TraceId is refused
    When the member tests a draft whose query selects only its variables
    Then the test is refused as invalid, asking for TraceId in the selection

  @unit
  Scenario: A query that selects no named variable is refused
    When the member tests a draft whose query selects TraceId and nothing else, sent with no mappings
    Then the test is refused as invalid, asking for a variable with a name

  # --- An evaluation the upgrade moved: no variables, its own mappings (ADR-274) ---

  @unit
  Scenario: A draft that selects its own variables is judged with the trace's files
    Given a trace whose user message holds text and an image, and a draft that selects its input
    When the member tests it with an LLM judge at trace level
    Then the judge gets the image with the input, as an online run does
    And the trace is read with the member's own permissions
    And a trace that cannot be read is an error, never judged as if it held no file
    And a preview, a conversation and an evaluator that reads no files read no trace

  @unit
  Scenario: A draft without variables is judged on the evaluation's own mappings
    Given a trace-level and a conversation-level draft whose query selects no variables, sent with the saved mappings
    When the member tests it
    Then the query finds the traces, and each is judged on the data an online run builds from those mappings
    And the trace is read with the member's own permissions, and the answer shows that data

  @unit
  Scenario: A draft on a trace that lost content at ingestion is judged with what it lost
    Given a trace whose input was dropped at ingestion, which an online run fails a privacy check on
    When a draft without variables is tested on it
    Then the run is told what the trace lost, and the verdict is the online run's

  @unit
  Scenario: A draft without variables gives the LLM judge the trace's system instructions
    Given a trace whose agent span carries system instructions
    When a draft without variables is tested on it with an LLM judge
    Then the judge is sent the request an online run sends, the instructions as its stable context
    And they are read with the member's own permissions

  @unit
  Scenario: A preview without variables lists the data the mappings give
    When the member previews a query without variables, sent with the saved mappings
    Then each matched trace is listed with the data an online run would build, and nothing is judged
    And a trace the mappings give nothing for is still listed

  @unit
  Scenario: The query's variables win over the mappings sent with them
    When the member tests a draft that selects variables and sends the saved mappings
    Then the draft evaluator runs with the query's variables

  @unit
  Scenario: A test reads the corrected examples the online runs read
    Given a saved judge that holds examples from corrected results
    When the member tests a draft that names it as the evaluator to read them from
    Then the judge reads the examples of the version its label names, or of the latest

  @unit
  Scenario: A test reads the examples changed in the editor and not saved yet
    Given a draft that holds an example no saved version has, and names no saved evaluator
    When the member tests it
    Then the judge reads that example

  # --- Beside what the saved evaluation answered ---

  @unit
  Scenario: A test of a saved evaluation sets each verdict beside its stored one
    Given a saved evaluation whose current version stored a verdict for two traces
    When the member tests a changed draft of it and names the saved evaluation
    Then each trace carries its stored verdict and whether the draft's agrees with it

  @unit
  Scenario: A test of a new evaluation compares nothing
    When the member tests a draft without naming a saved evaluation
    Then no stored verdict is read and no trace says whether it agrees

  @unit
  Scenario: Stored verdicts that cannot be read leave the test's own verdicts
    Given reading the stored verdicts does not answer in time
    When the member tests a draft of a saved evaluation
    Then the draft's verdicts are answered without a comparison

  @unit
  Scenario: The flag off refuses the test
    Given a project with release_online_evaluations_editor off
    When the member tests a draft
    Then the test is refused as unavailable and nothing is read

  @unit
  Scenario: Testing needs both managing evaluations and viewing traces
    When a member holding evaluations:view alone tests a draft
    Then the door refuses them before the handler runs