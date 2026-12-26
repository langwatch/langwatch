Feature: An evaluation never judges content hidden from the member who runs it
  A member's own run ("Try it out", a preview of an unsaved evaluation, a re-score) reads the trace
  with that member's access. Hidden content reads as a placeholder, and a verdict on it would be
  saved for everyone, so such a run is skipped. Nothing compares text with the placeholder, which a
  person can write too: the inputs are built as the member reads them and as captured, and a
  difference means hidden content.

  @unit
  Scenario: A run that reads hidden content is skipped with no verdict
    Given a member who may not see tool calls, and a trace whose output is hidden from them for it
    When they run an evaluator that reads the output, on the trace or in a preview
    Then the evaluator is not called and the run is skipped with no score, label or pass
    And its details say that the person who ran it cannot see all the content it reads

  @unit
  Scenario: A run that reads only visible content still gets a verdict
    Given a member who may not see tool calls, and a trace whose output is hidden from them for it
    When they run an evaluator that reads only the input
    Then the evaluator judges the input
    And a text a person wrote that reads like the placeholder is judged as written

  @unit
  Scenario: Hidden content in mapped steps or in a conversation's other turns skips the run
    Given a member who may not see tool calls
    When they run an evaluator that maps the trace's spans, or its whole conversation
    Then the run is skipped where a step or another turn holds content hidden from them
    And it gets its inputs where none does

  @unit
  Scenario: Hidden system instructions are left out of a judge's context
    Given a member who may not see system instructions
    When they preview an evaluation of a trace whose input and output they can read
    Then the judge gets both texts and no system instructions, never the placeholder

  @unit
  Scenario: A background evaluation reads a trace once, in full
    Given a run no member asked for, or a member nothing is hidden from
    When it evaluates a trace that holds tool calls
    Then the trace is read once and judged as captured
