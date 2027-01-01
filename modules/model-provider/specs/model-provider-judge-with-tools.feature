Feature: A judge calls tools before it submits its verdict
  The evaluation module hands the judge its instructions, a verdict schema and read-only tools. The
  model calls the tools it needs and ends by submitting one verdict. The number of calls, what they
  read and the time are limited, and each call is priced by itself. ADR-293
  (dev/docs/adr/293-the-agent-judge-reads-and-never-writes.md).

  @unit
  Scenario: The tool's answer reaches the model as a tool result, then the verdict ends the run
    Given a model that calls a tool once and then submits a verdict
    When the judge runs
    Then the tool is given the input the schema accepted
    And its answer is in the second call as a tool result
    And the verdict, the model and the two calls' cost together are answered

  @unit
  Scenario: Each finished step is reported as it ends
    Given a model that calls a tool once and then submits a verdict
    When the judge runs
    Then each step is reported with its number, its tools, its usage and its cost

  @unit
  Scenario: Every call names the online evaluation it is made for
    Given a judge that runs for an online evaluation
    When it asks for its model
    Then the spend rows of its calls name that online evaluation

  @unit
  Scenario: The last step may only submit the verdict
    Given a model that calls a tool on every step
    When the judge runs with at most three steps
    Then the third call is offered the verdict tool alone
    And a run that still gives none answers that its steps are used, with what they cost

  @unit
  Scenario: A judge that has read its limit has to answer
    Given a call that read more tokens than the limit
    When the next step is asked
    Then it is offered the verdict tool alone

  @unit
  Scenario: A judge that runs out of time answers that it did
    Given a tool that never answers
    When the time is up
    Then the judge answers that it timed out

  @unit
  Scenario: A call to a tool there is none of runs nothing
    Given a model that calls a tool it was not offered
    When the judge runs
    Then no tool runs and the model is told there is no such tool
    And the judge goes on

  @unit
  Scenario: A verdict the schema refuses can be given again
    Given a model whose first verdict breaks the schema
    When the judge runs
    Then the model is told why and its second verdict is the answer

  @unit
  Scenario: What a tool throws never reaches the model
    Given a tool that throws an error of ours
    When the judge calls it
    Then the model is told the tool could not be used
    And neither the model nor the log is given the error's text

  @unit
  Scenario: A model that cannot be forced is asked for its verdict once more
    Given a model that takes no forced tool and writes text instead of a verdict
    When the judge runs
    Then it is asked once for its verdict
    And a judge that writes text again answers that it wrote no verdict, with its steps left over

  @unit
  Scenario: A model that takes no tools is refused with the reason
    Given a model the catalogue says refuses tools, or one whose provider refuses them
    When the judge runs
    Then it is refused as evaluator_config_error with the reason model_takes_no_tools

  @unit
  Scenario: A provider that fails after a step keeps what the step cost
    Given a provider that answers the first call and fails the second
    When the judge runs
    Then the failure is ai_call_failed with the first call's cost

  @unit
  Scenario: A temperature the provider refuses to a judge with tools is asked again at its default
    Given a model that takes only its default temperature
    When the judge asks for temperature 0
    Then it asks again with temperature 1
    And a model that then writes text is asked once for its verdict, at temperature 1 too
