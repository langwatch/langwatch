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
  Scenario: A score is corrected to one the judge can give
    Given a result of a judge that scores from 0 to 1
    When the score is empty, is no number or is outside the range
    Then the correction cannot be saved

  @integration
  Scenario: A result of a judge without a label list takes any label
    Given a labelled result whose judge lists no labels
    When a person clicks Disagree
    Then they type the label it should be

  @integration
  Scenario: The judge's own answer cannot be saved as a correction
    When a person picks the answer the judge already gave
    Then the correction cannot be saved

  @integration
  Scenario: The only other label is picked already
    Given a result labelled "calm" of a judge with two labels
    When a person clicks Disagree
    Then the other label is picked

  @integration
  Scenario: The form opens on the person's own earlier correction
    Given a person already corrected the result, with a note
    When they click Disagree again
    Then the form holds their answer and their note as they are now, whatever was read before
    And the example is ticked only if the judge holds it

  @integration
  Scenario: Unticking takes an earlier example off the judge
    Given the judge holds the person's correction as an example
    When they untick "Use as an example for this judge" and save
    Then the judge no longer has the example, and the form says so

  @integration
  Scenario: The form says when a deploy label holds the example back
    Given an online evaluation that runs the judge's "production" label
    When a person saves a correction as an example
    Then it says the example takes effect once the label moves

  @integration
  Scenario: Leaving the form while it saves still adds the example
    When a person saves a correction as an example and closes the form at once
    Then the judge gets the example

  @integration
  Scenario: A result that cannot be read keeps what was typed
    Given a person typed a note
    When reading the result again fails
    Then the note is still there, with the error above it
    And a result that was never read, or has no answer, can still be cancelled

  @integration
  Scenario: The trace's annotations list says what a correction asks for
    Given a person corrected a result to fail
    When a person reads the trace's annotations
    Then it reads "Evaluation result" and "Should be Fail"
    And not that it is on a part no longer there

  @integration
  Scenario: Disagree is offered only where a correction can be saved
    Given online evaluations are off, or the trace is shared read-only
    Or the person may not annotate, or may not view annotations, evaluations or traces
    Then a result offers no Disagree
    And a result that was skipped or failed to judge offers none either
