Feature: Disagreeing with an evaluation result in the trace drawer
  As someone reading a trace
  I want to say an evaluation got it wrong, where I see its answer
  So that the correction is kept and the judge can learn from it

  Behind release_online_evaluations_editor; a correction is an annotation (ADR-283).

  @integration
  Scenario: A person disagrees with a result
    Given an evaluation result that passed on an open trace
    When a person clicks Disagree and writes why
    Then the form says it should be Fail
    And saving keeps the correction and adds it to the judge as an example

  @integration
  Scenario: A person corrects a result without teaching the judge
    When a person unticks "Use as an example for this judge" and saves
    Then the correction is kept and the judge is unchanged

  @integration
  Scenario: A corrected result says who corrected it and to what
    Given a result a person corrected to fail
    Then its card reads that it was corrected by them, to Fail

  @integration
  Scenario: An earlier result of the same evaluation can be corrected too
    Given an evaluation that ran twice on a trace, its first result corrected by a person
    When a person opens the earlier runs
    Then the first result reads that it was corrected
    And Disagree opens the form on that result

  @integration
  Scenario: A category result is corrected to another of its labels
    Given a result labelled "billing" of a judge with three labels
    When a person clicks Disagree
    Then they pick from the other two labels

  @integration
  Scenario: Disagree is offered only where a correction can be saved
    Given online evaluations are off, or the trace is shared read-only
    Or the person may not annotate, or may not view evaluations or traces
    Then a result offers no Disagree
    And a result that was skipped or failed to judge offers none either
