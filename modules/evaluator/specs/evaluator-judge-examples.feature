Feature: A judge learns from the results people corrected
  As a team that disagrees with its judge
  I want a corrected result kept on the judge as an example
  So that its next answers follow what our reviewers decided

  Examples live on the judge engine beside its failing answers, so each version keeps the ones it
  was judged with (ADR-283). A judge holds at most 8.

  Background:
    Given a project with release_online_evaluations_editor on
    And a pass/fail LLM judge "Polite"

  @unit
  Scenario: A corrected result becomes an example on a new version of the judge
    When a correction is added to the judge as an example
    Then the judge holds the example with its text, expected answer and note
    And a new version is appended by that person, saying an example was added
    And the version before it holds none

  @unit
  Scenario: The same correction added again replaces its example
    Given the judge holds an example from a correction
    When that correction changes and is added again
    Then the judge still holds one example, with the changed answer

  @unit
  Scenario: An example follows its changed correction
    Given the judge holds an example from a correction
    When the correction changes its answer and its note
    Then a new version holds the example with them, its text and place unchanged
    And adding the same example again writes no other version
    And an answer the judge cannot give takes the example off
    And a correction that is gone takes it off
    And every judge holding an example from the correction follows it, and no other changes
    And nothing changes in a project with online evaluations off

  @unit
  Scenario: A judge at its limit takes no more examples
    Given the judge holds 8 examples
    When another correction is added
    Then it is refused, saying to remove an example first
    And changing one it already holds still works

  @unit
  Scenario: Only a judge that can give the answer takes the example
    When an example is added to a code evaluator
    Or an example names a label a category judge does not have
    Then it is refused, saying this evaluator cannot use the example

  @unit
  Scenario: Removing an example appends a version without it
    Given the judge holds an example from a correction
    When a person removes it
    Then a new version holds no examples
    And removing it again changes nothing

  @unit
  Scenario: Editing the judge keeps its examples
    Given the judge holds an example
    When a person changes the judge's prompt or moves it to a decision model
    Then the judge still holds the example

  @unit
  Scenario: A save changes the judge and its examples in one version
    Given the judge holds an example
    When a person saves another prompt, adds an example and removes the one it held
    Then one new version holds the prompt and the added example alone

  @unit
  Scenario: A save keeps an example added since the judge was opened
    Given a person opened the judge before another added an example to it
    When they save an example of their own
    Then the judge holds both

  @unit
  Scenario: A save adds an example as its correction is by then
    Given a person added a correction to the judge in its editor and has not saved
    When another changes that correction's answer and note, and the first person saves
    Then the judge holds the example with the changed answer and note

  @unit
  Scenario: A save with an example whose correction is gone is refused whole
    Given a person added two corrections to the judge in its editor and has not saved
    When one is deleted, or no longer corrects anything, and they save
    Then it is refused, naming the correction that is gone, and the judge is unchanged

  @unit
  Scenario: A save past the limit, or with an answer the judge cannot give, is refused whole
    Given the judge holds 8 examples
    When a person saves another prompt and one more example
    Then it is refused, saying a judge holds at most 8, and the prompt is unchanged
    And a save that turns the 8 into another result type takes examples of that type
    And an example the changed judge cannot answer is refused
    And a save whose type no judge is known for takes no example, and the judge is unchanged

  @unit
  Scenario: A save that adds an example needs permission to read annotations
    Given the example a save adds holds its correction's current answer and note
    Then creating or saving an evaluator with an added example asks for annotations:view
    And a save that adds none does not

  @unit
  Scenario: A save whose examples cannot be kept is refused whole
    Given the judge holds an example
    When online evaluations go off while a person's save removes that example
    Then it is refused, and the judge is unchanged

  @unit
  Scenario: One correction named twice in a save is one example
    When a person saves the judge with the same correction added twice
    Then the judge holds one example of it
    And it takes one of the 8 places

  @unit
  Scenario: Examples the judge can no longer answer are dropped
    Given a category judge holding an example for each of two labels
    When a person renames one label
    Then the judge keeps the example of the other label alone
    And turning it into a pass/fail judge drops both

  @unit
  Scenario: A score example outside the judge's range is dropped
    Given a judge that scores from 0 to 1, as one that names no range does
    And it holds an example scored 0.2
    When an example scored 50 is added
    Then it is refused
    And changing the range to 1 to 10 drops the example scored 0.2

  @unit
  Scenario: A copy into another project carries no examples
    Given the judge holds an example
    When it is copied into another project
    Then the copy holds no examples
    And pushing the judge onto a copy keeps the examples that copy already had

  @unit
  Scenario: Two examples added at the same moment are both kept
    When two people each add an example at the same moment
    Then the judge holds both

  @unit
  Scenario: An example added while the judge is saved is kept
    When a person adds an example while another saves the judge's prompt, or its name
    Then the judge holds the example and the new prompt or name
    And a push onto a copy keeps the example added to that copy at the same moment

  @unit
  Scenario: A project with online evaluations off takes no examples
    Given release_online_evaluations_editor is off
    When an example is added
    Then it is refused

  @unit
  Scenario: The text of an example is cut to what an example keeps
    Given a result whose text is longer than an example keeps
    When it is added as an example
    Then every variable keeps its start and end, inside the example's limit
