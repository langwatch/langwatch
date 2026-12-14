Feature: An online evaluation can run after another evaluation's result
  An online evaluation's query can read another evaluation's result with a condition such as
  TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'task-resolved' AND Label = 'unresolved').
  The match plan names that evaluation in runsAfter. Only a positive IN on the results the other
  evaluation reports counts, with a Status condition only on processed, error or skipped; a NOT IN
  or any other read of its results stays an ordinary condition, judged when the trace settles.
  The editor reads runsAfter from the parse the server answers. The monitor module keeps the dependency graph
  of a project's online evaluations: it refuses a save that would make an evaluation run after
  itself, directly or through others, and a save that would make a chain longer than 3
  evaluations. It answers which evaluations run after a given one, with each one's place in its
  chain. The editor offers "Another evaluation" as a condition and greys out the evaluations that
  would loop. ADR-249 (dev/docs/adr/249-online-evaluation-dependent-runs.md).

  Background:
    Given a project with release_online_evaluations_foundations on

  @unit
  Scenario: An evaluation that runs after another one is saved with its dependency
    Given an online evaluation "Task resolved"
    When an evaluation is saved with a condition on the result of "Task resolved"
    Then it is saved and its match plan depends on "Task resolved"

  @unit
  Scenario: Only a positive IN on results another evaluation reports makes a query run after it
    When a trace-level query reads the results of "Task resolved"
    Then its plan runs after "Task resolved" for a positive IN, with or without a Status of processed, error or skipped
    And it runs after nothing for a NOT IN, a Status no result is reported with, or a Status it must not have
    And every one of them still reads "Task resolved" in dependsOn

  @unit
  Scenario: A query on traces another evaluation never judged does not run after it
    Given an online evaluation "Not judged yet" whose query is TraceId NOT IN the results of "Task resolved"
    When "Task resolved" is saved with a condition on the result of "Not judged yet"
    Then it is saved, since "Not judged yet" does not run after "Task resolved"

  @unit
  Scenario: An evaluation that would run after itself is refused
    Given an online evaluation "Task resolved"
    When "Task resolved" is saved with a condition on its own result
    Then the save is refused with query_dependency_cycle on the query field

  @unit
  Scenario: A loop through another evaluation is refused
    Given an online evaluation "Why not resolved" that runs after "Task resolved"
    When "Task resolved" is saved with a condition on the result of "Why not resolved"
    Then the save is refused with query_dependency_cycle on the query field
    And the message names "Why not resolved"

  @unit
  Scenario: A loop through two other evaluations is refused
    Given "B" runs after "A" and "C" runs after "B"
    When "A" is saved with a condition on the result of "C"
    Then the save is refused with query_dependency_cycle on the query field

  @unit
  Scenario: A chain of three evaluations is saved
    Given "B" runs after "A"
    When "C" is saved with a condition on the result of "B"
    Then it is saved

  @unit
  Scenario: A chain longer than three evaluations is refused
    Given "B" runs after "A" and "C" runs after "B"
    When "D" is saved with a condition on the result of "C"
    Then the save is refused with query_dependency_chain_too_deep on the query field

  @unit
  Scenario: Making the first evaluation of a chain run after another is refused when the chain grows past three
    Given "B" runs after "A" and "C" runs after "B"
    When "A" is saved with a condition on the result of "Z"
    Then the save is refused with query_dependency_chain_too_deep on the query field

  @unit
  Scenario: A condition on an evaluation the project does not hold starts a chain
    When an evaluation is saved with a condition on the result of an SDK evaluation "custom-check"
    Then it is saved and its match plan depends on "custom-check"

  @unit
  Scenario: A save that names no dependency is not checked against the graph
    Given an older loop between "A" and "B" that a race left behind
    When an evaluation with no condition on another evaluation is saved
    Then it is saved

  @unit
  Scenario: The evaluations that run after one are found with their place in the chain
    Given "B" runs after "A" and "C" runs after "B"
    When the evaluations that run after "B" are asked for
    Then the answer is "C" at place 3 in its chain

  @unit
  Scenario: A disabled evaluation that runs after one is not found
    Given "B" runs after "A" and is disabled
    When the evaluations that run after "A" are asked for
    Then the answer is empty

  @unit
  Scenario: An evaluation caught in a loop is found without a place
    Given an older loop between "A" and "B" that a race left behind
    When the evaluations that run after "A" are asked for
    Then the answer is "B" with no place in a chain

  @unit
  Scenario: The editor offers another evaluation as a condition and prints it into the query
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    And the project has an online evaluation "Task resolved"
    When a member adds the condition "Another evaluation", picks "Task resolved" and the answer "unresolved"
    Then the query reads the result of "Task resolved" with the label "unresolved"
    And the sentence shows "After: Task resolved = unresolved"

  @unit
  Scenario: A pass or fail answer prints as the verdict
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    When a member adds the condition "Another evaluation" on "Task resolved" with the answer "failed"
    Then the query reads the result of "Task resolved" where it did not pass

  @unit
  Scenario: The editor greys out an evaluation that would loop
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    And "Why not resolved" runs after "Task resolved"
    When a member edits "Task resolved" and opens the condition "Another evaluation"
    Then "Why not resolved" cannot be picked and says it would loop

  @unit
  Scenario: A condition on another evaluation reads in either predicate order
    Given a query whose condition reads "WHERE Label = 'unresolved' AND EvaluatorId = 'monitor_task'"
    When the editor reads the condition
    Then it reads as "After: Task resolved = unresolved", as the server reads the dependency

  @unit
  Scenario: The editor says when it could not load the other evaluations and retries
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    And the project's evaluations cannot be read
    When a member picks "Another evaluation" as a condition field
    Then the picker says it could not load the other evaluations, with Retry
    And Retry reads them again

  @unit
  Scenario: A save the server refuses for a loop names the evaluation in the editor
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    When a member saves a query that the server refuses with query_dependency_cycle
    Then the editor shows the refusal's message above the form
    And no generic save failure is reported

  @unit
  Scenario: A refused loop can be saved again once the other evaluation changed
    Given the editor shows a loop the server refused for the query
    When the member edits the query and puts it back
    Then the refusal is no longer shown
    And pressing Save sends the query to the server again

  @unit
  Scenario: A refused loop on a changed judge still asks for a version message
    Given a saved evaluation whose judge the member changed
    And the server refused the last save for a loop in the query
    When the member changes the judge again and presses Save
    Then the editor asks for a version message before saving

  @unit
  Scenario: The editor reads what a query runs after from the server's parse
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    When the query reads "Task resolved" results with a Score condition the words cannot draw
    Then What to evaluate says it runs when the "Task resolved" result lands on a trace
    And the prompt may read {{upstream_result}}
    When the query is TraceId NOT IN the results of "Task resolved"
    Then it says nothing about running after "Task resolved"
    And a prompt reading {{upstream_result}} is refused

  @unit
  Scenario: Without the micro-batch flag the editor offers no other evaluation
    Given release_online_evaluations_editor on and release_online_evaluations_microbatch off
    When a member opens the condition form
    Then "Another evaluation" is not offered

  @unit
  Scenario: A query that runs after another evaluation says when it runs and what the judge can read
    Given release_online_evaluations_editor and release_online_evaluations_microbatch on
    When the query has a condition on the result of "Task resolved"
    Then What to evaluate says it runs when the "Task resolved" result lands on a trace
    And it names upstream_result and upstream_details as variables the judge can read
    And the prompt may use {{upstream_result}} without an unknown variable issue
