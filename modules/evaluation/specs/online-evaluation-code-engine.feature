Feature: An online evaluation runs inline code as its code engine, with named variables
  As a LangWatch user
  I want an online evaluation on a code evaluator to hand my code the variables it names, and to
  tell me plainly when the code cannot run or returns the wrong thing
  So that a mistake in my code or my mapping shows up as an error on the run instead of a quiet
  wrong verdict

  A code evaluator's program is stored inline on its evaluator version, with the variables it
  reads named as its inputs. While a project has release_online_evaluations_editor on, an online
  evaluation whose resolved evaluator version stores the inline code engine (ADR-234) runs it
  with the code engine's checks (ADR-242): every variable the code names must have a value on the
  run (empty text, 0 and None are values), the code runs in the code sandbox of the NLP engine and is stopped after 30
  seconds, and each field it returns must have its type. A version saved before
  engines were stored, the flag off or unreadable, a guardrail, the evaluate API or a workflow
  evaluator run as before: a missing variable reads as empty text and
  the returned fields are coerced. A template's code is always inline: a workflow evaluator runs
  its workflow's latest version, which a template cannot pin.

  # --- Routing ---

  @unit
  Scenario: An online evaluation on inline code runs it with the code engine's checks
    Given a project with release_online_evaluations_editor on
    And a monitor whose evaluator version is inline code reading "question" and "answer"
    When an evaluation runs for a trace
    Then the code evaluator runs that version with the code engine's checks and a 30 second limit
    And the code receives "question" and "answer" under their own names, mapped from the trace

  @unit
  Scenario: The flag off runs inline code as before
    Given a project with release_online_evaluations_editor off
    When the same evaluation runs for a trace
    Then the code evaluator runs without the code engine's checks

  @unit
  Scenario: A flag that cannot be read runs inline code as before
    Given a project whose release_online_evaluations_editor flag read fails
    When the same evaluation runs for a trace
    Then the code evaluator runs without the code engine's checks and the run is not held up

  @unit
  Scenario: Only a monitor's inline code runs with the code engine's checks
    Given a project with release_online_evaluations_editor on
    When a guardrail, a run with no monitor, or a monitor whose version is workflow code runs a code evaluator
    Then it runs without the code engine's checks

  @unit
  Scenario: Code saved before engines were stored keeps running as before
    Given a project with release_online_evaluations_editor on
    And a monitor whose code evaluator version stores no engine
    When an evaluation runs for a trace
    Then the code evaluator runs without the code engine's checks
    And a version that stores its engine runs with them

  # --- Variables ---

  @unit
  Scenario: Every variable the code reads reaches it by name
    Given a code engine run whose code reads "answer" and "expected"
    When the evaluation supplies both
    Then the sandbox runs the code with "answer" and "expected" as its inputs

  @unit
  Scenario: A variable the evaluation does not supply fails the run before the code starts
    Given a code engine run whose code reads "answer" and "expected"
    When the evaluation supplies only "answer"
    Then the code does not run
    And the run records an error of type CodeVariableMissing naming "expected"

  @unit
  Scenario: A variable mapped to a source the trace lacks fails the run before the code starts
    Given a code engine run whose code reads "answer" and "expected"
    When the evaluation maps "expected" but the trace has no value at its source
    Then the code does not run
    And the run records an error of type CodeVariableMissing naming "expected"

  @unit
  Scenario: Empty text, 0 and None are values the code receives
    Given a code engine run whose code reads "answer" and "expected"
    When the evaluation supplies "expected" as empty text, 0 or None
    Then the code runs, with "expected" as text the way every supplied value reaches it: "", "0" and ""

  @unit
  Scenario: Outside the code engine a missing variable still reads as empty text
    Given a code evaluator run without the code engine's checks
    When the evaluation supplies only "answer"
    Then the code runs with "expected" as empty text

  # --- Failures ---

  @unit
  Scenario: The code engine asks the sandbox to stop the code after its time limit
    Given a code engine run
    When its code is handed to the sandbox
    Then the code node carries the engine's time limit as timeout_ms

  @unit
  Scenario: Code stopped at its time limit records a timeout
    Given a code engine run whose code runs past 30 seconds
    When the sandbox stops it
    Then the run records an error of type CodeTimeout saying the code timed out at a limit of 30 s, or the engine's own shorter limit

  @unit
  Scenario: Code that does not compile records a syntax error
    Given a code engine run whose code has a syntax error
    When the sandbox reports it
    Then the run records an error of type CodeSyntaxError with Python's message and line

  @unit
  Scenario: Code that raises records the exception
    Given a code engine run whose code raises a ValueError
    When the sandbox reports it
    Then the run records an error of type CodeRaised with the exception's message and traceback

  @unit
  Scenario: A SyntaxError raised while the code runs records the exception
    Given a code engine run whose code compiles but parses other text that is not valid Python
    When the sandbox reports a SyntaxError that does not name the code's own file
    Then the run records an error of type CodeRaised, not CodeSyntaxError

  @unit
  Scenario: A failure of the engine itself is not blamed on the code
    Given a code engine run
    When the sandbox reports a failure with no Python exception
    Then the run records an error of type CodeEngineFailed with the sandbox's message
    And a server that cannot run code at all is named instead: see exact-checks-on-code-engine.feature

  @unit
  Scenario: A server that runs no code says so in plain words
    Given a code evaluator run from Test it, an online evaluation, a guardrail or the evaluate API
    When the sandbox answers that code blocks are disabled on this server
    Then the evaluator's result is an error that says running code is switched off on this server
    And it holds nothing of the sandbox's own message

  @unit
  Scenario: Code that got no turn in the sandbox answers that it was busy
    Given a code evaluator run, with or without the code engine's checks
    When the sandbox answers that too many code runs are in progress
    Then the evaluator's result is an error of type CodeRunnerBusy that says to try again
    And a run in the queue handles that result before anything is recorded

  @unit
  Scenario: A queued online run whose code got no turn is tried again
    Given a queued online evaluation on code whose next attempt is inside its retry window
    When the sandbox answers that too many code runs are in progress
    Then the run is tried again after 5 seconds instead of recording an error
    And a run outside the queue answers the error to its caller

  @unit
  Scenario: A workflow evaluator whose code got no turn is busy like a code evaluator
    Given a workflow evaluator with a code block
    When the sandbox answers that too many code runs are in progress
    Then the evaluator's result is an error with the cause evaluator_busy that says to try again
    And a queued online run is tried again after 5 seconds instead of recording it

  @unit
  Scenario: A run that stays busy is tried again every 5 seconds
    Given a queued online evaluation whose code got no turn on attempt 2 or attempt 8
    When its next attempt is planned
    Then it starts 5 seconds later
    And an evaluator service that is not up keeps its doubling wait

  @unit
  Scenario: A queued online run that stays busy past the retry window records the error
    Given a queued online evaluation on code whose next attempt is after its retry window
    When the sandbox answers that too many code runs are in progress
    Then the run records an error that says to try again
    And no further attempt is sent

  # --- Results ---

  @unit
  Scenario: A result whose fields have their types is recorded as returned
    Given a code engine run whose code returns passed True, score 0.8 and details
    Then the run records passed, the score and the details as returned

  @unit
  Scenario: A passed that is not True or False fails the run
    Given a code engine run whose code returns passed as the string "yes"
    Then the run records an error of type CodeResultInvalid naming passed
    And no verdict is recorded

  @unit
  Scenario: A score that is not a number fails the run
    Given a code engine run whose code returns score as the string "high" or as True
    Then the run records an error of type CodeResultInvalid naming score

  @unit
  Scenario: A result with none of passed, score or label fails the run
    Given a code engine run whose code returns only details, or nothing
    Then the run records an error of type CodeResultInvalid

  @unit
  Scenario: Outside the code engine returned fields are still coerced
    Given a code evaluator run without the code engine's checks
    When its code returns passed as the string "true" and score as the string "0.5"
    Then the run records passed true and score 0.5

  # --- Templates ---

  @unit
  Scenario: A template refuses workflow-backed code
    Given an engine that is workflow code
    When it is checked as a template's engine
    Then it is refused, saying a template's code runs inline

  @unit
  Scenario: A template accepts inline code and every other engine
    Given an engine that is inline code, an LLM judge or a specialised check
    When it is checked as a template's engine
    Then it is allowed
