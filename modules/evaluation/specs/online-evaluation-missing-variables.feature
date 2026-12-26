Feature: A judge that reads a variable its query does not select is an error
  An online evaluation with a query gives its judge only the variables the query selects. An
  evaluator can change on its own, from another evaluation that shares it or from a save that
  stopped half way, and then name a variable the query does not select. The judge would answer
  over blank text, so the run is recorded as an error naming the variable, with no model call.
  An evaluation whose own mappings build the data is judged as before.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: A prompt variable the query does not select is an error naming it
    Given an online evaluation whose query selects question and not output
    And its LLM judge or decision model has a prompt that reads {{output}}
    When a trace the micro-batch matched is judged
    Then the run is an error naming {{output}} and saying to add it in What to evaluate
    And no judge is called and neither the daily cap nor a budget is checked

  @unit
  Scenario: A trace judged on arrival checks the prompt's variables too
    Given a query the arriving trace answers, which selects question and not output
    When a trace arrives for a judge whose prompt reads {{output}}
    Then the run is an error naming {{output}}

  @unit
  Scenario: A batch item checks the prompt's variables too
    Given a batch evaluation whose query selects question and not output
    When a window's item is judged by a prompt that reads {{output}}
    Then the run is an error naming {{output}}

  @unit
  Scenario: PII detection over neither input nor output is an error, not a pass
    Given a PII evaluation whose query selects neither input nor output
    When a matched trace is checked
    Then the run is an error saying to add input or output in What to evaluate
    And a query that selects either one is checked as before

  @unit
  Scenario: A selected variable that is empty on this trace is not an error
    Given a query that selects question, which is empty or absent on this trace
    When a judge whose prompt reads {{question}} runs
    Then it is judged as before

  @unit
  Scenario: A queued match is checked against the variables it carries
    Given a trace matched and queued while the query selected question only
    And the query was then saved selecting output too, with a prompt that reads {{output}}
    When the queued run is judged
    Then the run is an error naming {{output}}, since the run carries no value for it
    And a variable the query selected that was absent on the trace is carried as empty

  @unit
  Scenario: Variables the query does not provide count when the run provides them
    Given an evaluation that runs after another one, with a prompt reading {{upstream_result}} and {{upstream_details}}
    When a matched trace is judged with that result
    Then it is judged as before
    And an LLM judge prompt that reads {{system_instructions}} is not reported missing, since the trace can provide it

  @unit
  Scenario: An evaluation judged from its own mappings is not checked
    Given an evaluation with no query, one whose query selects no variables, or a project with the flag off
    When its judge's prompt reads a variable nothing maps
    Then it is judged as before
