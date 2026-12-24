Feature: The evaluate API and guardrails run the same LLM judge as online evaluations
  As a LangWatch user
  I want an LLM judge to give the same answer as a guardrail, over the API and online
  So that one evaluator means one thing wherever it runs

  While a project has release_online_evaluations_editor on, a pass/fail, score or category LLM
  judge called over the evaluate API, the SDKs, a guardrail, a scenario or an experiment runs on
  the judge in the evaluation module (ADR-238), with the evaluator's own model and the project's
  own provider key. The request and the response keep the shape callers parse today. Off, or when
  the flag cannot be read, the call goes to langevals.

  # --- Routing ---

  @unit
  Scenario: An evaluate call runs the LLM judge in the app while the flag is on
    Given a project with release_online_evaluations_editor on
    When a pass/fail, a score and a category judge are each called over the evaluate API
    Then each is asked through judgeStructured with the model the evaluator names
    And langevals is never called

  @unit
  Scenario: The flag off or unreadable keeps an evaluate call on langevals
    Given a project with release_online_evaluations_editor off, or one whose flag read fails
    When an LLM judge is called over the evaluate API
    Then langevals answers it and judgeStructured is never called

  @unit
  Scenario: Only an LLM judge call moves
    Given a project with release_online_evaluations_editor on
    When a moderation check, or an evaluator that is not an LLM judge, is called over the evaluate API
    Then langevals answers it as before

  @unit
  Scenario: A judge call whose content is an image stays on langevals
    Given a project with release_online_evaluations_editor on
    When a judge is called with an input, output or context that is one image and nothing else
    Then langevals answers it, since the judge in the app reads text only
    And a text that mentions an image address runs in the app

  # --- What the caller reads ---

  @unit
  Scenario: The response keeps the fields langevals answers with
    Given the same verdict from langevals and from the judge in the app
    When a pass/fail, a score and a category judge are each called with the flag off, then on
    Then the two response bodies are equal, the empty fields and the cost included
    And no token count reaches the caller

  @unit
  Scenario: A judge call with nothing to judge is skipped as before
    Given a project with release_online_evaluations_editor on
    When a judge is called with empty data, as an evaluation and as a guardrail
    Then the response body equals the one with the flag off
    And the guardrail passes

  @unit
  Scenario: A guardrail whose judge fails lets the request through as before
    Given a project with release_online_evaluations_editor on
    When a guardrail's judge call is refused by the provider
    Then the response is an error with the kind and hint the caller reads today
    And it says passed true, so the request is not blocked

  # --- What the judge is asked ---

  @unit
  Scenario: The variables a caller sends fill the judge's prompt
    Given a judge whose prompt names {{policy}}
    When it is called over the evaluate API with a policy field beside the output
    Then the judge reads the prompt with the policy filled in

  @unit
  Scenario: A judge keeps the temperature and reasoning effort its evaluator names
    Given an evaluator whose settings name a temperature and a reasoning effort
    When it runs in the app
    Then the judge call carries both
    And without them it asks for a deterministic verdict

  @unit
  Scenario: A guardrail's deadline stops its judge
    Given a guardrail whose caller stops waiting
    When its judge call is still running
    Then the judge call is told to stop
