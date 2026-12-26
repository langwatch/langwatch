Feature: A decision model judge asks several questions in one request, with a reason code on a fail
  As a LangWatch user
  I want a decision model judge to answer a few questions about a trace in one request, and to
  say why a run failed from a list of reasons I give it
  So that I learn more from each judged trace without paying for the text more than once, and can
  count failures by their reason

  An evaluator on a decision model (the decision engine) can hold extra questions and a list of
  reason codes beside its own question (ADR-240). While a project has
  release_online_evaluations_editor on, an online evaluation asks them all in the same Instant
  Evals request as the verdict question. The verdict question, built from the evaluator's own
  prompt and result type, alone decides the verdict. The extra answers are written to the
  details. The reason answer is read only when the run fails, after the failing answers decided
  it, and is stored in the result's Reason column.

  # --- The request ---

  @unit
  Scenario: The extra questions and the reason question ride the verdict question's request
    Given a project with release_online_evaluations_editor on
    And a monitor whose evaluator is a pass/fail judge on a decision model with a "tone" question and three reasons
    When an evaluation runs for a trace
    Then Instant Evals is called once, with the verdict question, then "tone", then the reason question
    And the reason question offers the three reasons and "other"

  @unit
  Scenario: The flag off asks the verdict question alone
    Given a project with release_online_evaluations_editor off
    When the same evaluation runs for a trace
    Then Instant Evals is asked the verdict question alone
    And the run records no reason

  @unit
  Scenario: A flag that cannot be read asks the verdict question alone
    Given a project whose release_online_evaluations_editor flag read fails
    When the same evaluation runs for a trace
    Then Instant Evals is asked the verdict question alone and the run is not held up

  @unit
  Scenario: Only a monitor's decision engine asks extra questions
    Given a project with release_online_evaluations_editor on
    When a decision judge with no questions or reasons, or a run with no monitor, evaluates a trace
    Then Instant Evals is asked the verdict question alone

  @unit
  Scenario: The text is fitted to the room every question leaves
    Given a judge asking extra questions
    When its request is built
    Then the text is cut to the room left after all its questions, not after the verdict question alone

  @unit
  Scenario: Questions that leave no room for text skip the run instead of judging nothing
    Given a judge whose questions fill the whole request
    When its request is built
    Then no request is sent and the run is skipped as input too large

  @unit
  Scenario: A run with extra questions is judged afresh, and its verdict is still kept
    Given a monitor keeping its Instant Evals verdicts
    When a decision judge with extra questions evaluates a trace
    Then no kept verdict is recalled, since a kept verdict holds the verdict question alone
    And the verdict question's answer is kept, as every monitor judgment is

  # --- The answers ---

  @unit
  Scenario: The verdict question alone decides the verdict; the extra answers go to the details
    Given the judge answers the verdict question true and "tone" polite
    When the result is read
    Then the run passes as the verdict question answered
    And the details end with the "tone" answer

  @unit
  Scenario: Each answer in the details sits under its question's text
    Given a decision judge asks its verdict question and the extra question "Is the reply polite?"
    When the judge answers both
    Then the details show the verdict question's text with its answer first
    And then "Is the reply polite?" with its answer, never the question's id

  @unit
  Scenario: A failed run records the reason the judge picked
    Given a project recording result columns
    And a judge whose verdict question failed and whose reason question answered "wrong_order"
    When the run is reported
    Then its Reason column reads "wrong_order"

  @unit
  Scenario: A passed run records no reason, whatever the reason question answered
    Given a judge whose verdict question passed and whose reason question answered "wrong_order"
    When the run is reported
    Then its Reason column is empty

  @unit
  Scenario: The failing answers decide the fail the reason is read on
    Given a category judge on a decision model marking "unsolved" as failing, with reasons
    When it answers "unsolved" and the reason "stalled"
    Then the run fails and records the reason "stalled"
    And when it answers "solved", the run passes and records no reason

  @unit
  Scenario: A run the judge did not answer records its cause, no judge reason code and no extra lines
    Given a judge whose request was skipped or refused
    When the run is reported
    Then the result is the skip or error it was before, naming that skip's code or that error's cause
    And it carries no reason code from the judge

  # --- Saving ---

  @unit
  Scenario: Questions and reasons are saved on a decision model judge's engine
    Given a project with release_online_evaluations_editor on
    When a user saves a pass/fail judge on a decision model with a "tone" question and reasons
    Then the evaluator records the decision engine with the question and the reasons
    And a later save that does not name them keeps them, and sending null clears them

  @unit
  Scenario: Questions and reasons on a judge that is not on a decision model are refused
    When a user saves them on a judge on another model, or on an exact match check
    Then the save is refused as a validation error on decisionAsks

  @unit
  Scenario: Invalid questions and reasons are refused
    When a user saves reasons on a score judge, a reserved or repeated question id, "other" in the reasons, or a score question past 10 levels
    Then each save is refused as a validation error on decisionAsks

  @unit
  Scenario: Questions and reasons are refused while the project records no engine
    Given a project with release_online_evaluations_editor off
    When a user saves a decision model judge with reasons
    Then the save is refused, so they are never silently dropped

  @unit
  Scenario: A stored decision engine keeps its questions while its model stays a decision model
    Given a version whose stored engine is the decision engine with a question and reasons
    When its engine is read with the legacy fields still naming a decision model
    Then the questions and reasons are read with it
    And once the legacy fields name another model, the LLM judge engine is read without them

  @unit
  Scenario: No request asks a score question on more than ten levels
    Given an engine with a score question
    When its range is not 2 to 10 whole levels
    Then a save and an estimate request refuse it
    And a run and a test ask it on ten levels, and write the answer on its own range

  @unit
  Scenario: A stored question scored 0 to 100 keeps running, and only a save refuses it
    Given an evaluator already stored with a question scored 0 to 100
    When it is run, tested, listed, opened in the editor, read over REST, priced or moved to its engine
    Then none of them refuses it, and the question is read as it is stored
    And a save that sends the question again is refused until its range is 2 to 10 levels
