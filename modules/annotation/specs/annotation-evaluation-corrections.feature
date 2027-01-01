Feature: A person corrects an evaluation result with an annotation
  As someone reviewing what an online evaluation answered
  I want my correction kept as an annotation on that result
  So that the trace shows who disagreed, what the answer should have been and why

  An annotation anchored to an evaluation result names it by its evaluation id, and may carry a
  correction: a verdict, a label or a score (ADR-283).

  @unit
  Scenario: A comment can name an evaluation result
    Given an evaluation result on a trace
    When a person comments on that result
    Then the annotation keeps the evaluation id as its anchor
    And it reads as being about the "Evaluation result"

  @unit
  Scenario: A correction says what the result should have been
    Given an evaluation result that passed
    When a person annotates it saying it should have failed, with a note
    Then the annotation keeps the correction and the note
    And reading the trace's annotations answers the correction

  @unit
  Scenario: A correction belongs to an evaluation result alone
    When a comment on a span, or on the trace itself, carries a correction
    Then it is refused, naming the correction
    And adding one to that comment later is refused too

  @unit
  Scenario: A correction is saved, kept and cleared through the app's own calls
    When a person creates an annotation on a result with a correction
    Then it keeps the correction
    And an edit that names no correction keeps it, one that changes it changes it
    And one that clears it leaves none

  @integration
  Scenario: A project's corrections are listed newest first
    Given corrections of results, plain comments on results and comments on traces
    When the newest corrections of the project are asked for
    Then only the corrections are answered, newest first, up to the number asked
    And asked for on traces only, none is answered

  @unit
  Scenario: A correction names at least one answer
    When a correction names no verdict, no label and no score
    Then it is refused

  @unit
  Scenario: Editing a comment without naming its correction keeps the correction
    Given an annotation that corrects a result
    When its comment is edited without naming a correction
    Then the correction stays as it was

  @integration
  Scenario: The Annotations page says what a correction asks for
    Given an annotation that corrects a result to fail, with or without a note
    When a person reads the Annotations page or exports it
    Then its comment reads "Should be Fail", then the note

  @unit
  Scenario: A deleted annotation is recorded with what it was on
    Given an annotation that corrects a result
    When it is deleted
    Then the recorded fact names the result it was on

  @unit
  Scenario: The public annotation shape stays as documented
    Given an annotation that corrects a result
    When the public API answers it
    Then the documented shape names no correction
    And the answer still carries it for a caller that reads it

  @integration
  Scenario: Two simultaneous corrections by one reviewer leave one annotation
    Given one person reviewing the same evaluation result in two tabs
    When both tabs save a correction together
    Then only one creation succeeds and the other reports an existing correction
    And the refused creation leaves the first note unchanged
    And a separate comment cannot become a second correction
    And another person's correction stays separate
