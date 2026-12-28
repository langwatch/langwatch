Feature: The evaluate API and guardrails run the same LLM judge as online evaluations
  As a LangWatch user
  I want an LLM judge to give the same answer as a guardrail, over the API and online
  So that one evaluator means one thing wherever it runs

  While a project has release_online_evaluations_editor on, a pass/fail, score or category LLM
  judge called over the evaluate API, the SDKs, a guardrail, a scenario or an experiment runs on
  the judge in the evaluation module (ADR-238), with the evaluator's own model and the project's
  own provider key. The request and the response keep the shape callers parse today. Off, or when
  the flag cannot be read, the call goes to langevals, unless the judge's prompt or messages name
  {{expected_output}} or {{conversation}}: langevals is not sent those, so it runs in the app.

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
  Scenario: A judge that names the expected output or the conversation is not sent to langevals
    Given a project with release_online_evaluations_editor off
    When a judge whose prompt or messages name either field is called over the evaluate API
    Then it is asked through judgeStructured with that field and langevals is never called

  @unit
  Scenario: Only an LLM judge call moves
    Given a project with release_online_evaluations_editor on
    When a moderation check, or an evaluator that is not an LLM judge, is called over the evaluate API
    Then langevals answers it as before

  # --- What the caller reads ---

  @unit
  Scenario: The response keeps the fields langevals answers with
    Given the same verdict from langevals and from the judge in the app
    When a pass/fail, a score and a category judge are each called with the flag off, then on
    Then the two response bodies are equal, the empty fields and the cost included
    And no token count reaches the caller
    But with the flag on a category judge that answers only a label does not pass as a guardrail

  @unit
  Scenario: A judge call that names no model runs on the catalogue's model
    Given a project with release_online_evaluations_editor on
    When a judge is called with settings that name no model, as a dataset evaluation does
    Then it is asked on the model its evaluator lists by default, not the project's default one
    And it is refused when the project did not enable that model
    And a call that names a model runs on that model

  @unit
  Scenario: A judge call with nothing to judge is skipped as before
    Given a project with release_online_evaluations_editor on
    When a judge is called with no input, output or context, as an evaluation and as a guardrail
    And one such call sends a policy field its prompt names
    Then an evaluation's response body equals the one with the flag off and no model is called
    And with the flag off the guardrail is skipped and passes
    And with the flag on it does not pass (guardrail-api.feature)

  @unit
  Scenario: A judge model the project did not enable is refused as before
    Given a judge whose model is outside the enabled and custom models of its provider
    When it is called over the evaluate API with the flag off, then on
    Then the two response bodies are equal and their hint says the model is not enabled
    And as a guardrail they differ only in the verdict, which is passed false with the flag on
    And no judge call is made

  @unit
  Scenario: A guardrail whose judge fails does not pass while the flag is on
    Given a project with release_online_evaluations_editor on
    When a guardrail's judge call is refused by the provider, on the guardrail or the evaluate route
    Then the response is an error with the kind and hint the caller reads today, and a code
    And it says passed false, so the request is blocked (ADR-282)

  @unit
  Scenario: A guardrail whose judge fails lets the request through as before while the flag is off
    Given a project with release_online_evaluations_editor off, or one whose flag read fails
    When a guardrail's judge call fails on langevals
    Then the response is an error with the kind and hint the caller reads today and no code
    And it says passed true, so the request is not blocked

  # --- What the judge is asked ---

  @unit
  Scenario: The variables a caller sends fill the judge's prompt
    Given a judge whose prompt names {{policy}}
    When it is called over the evaluate API with a policy field beside the output
    Then the judge reads the prompt with the policy filled in

  @unit
  Scenario: A field the caller did not send is read as empty in the judge's prompt
    Given a judge whose prompt names {{conversation}}, {{expected_output}} and {{policy}}
    When it is called over the evaluate API with only an input and an output
    Then the conversation and the expected output are sent empty
    And the policy, which is no field of the evaluator, stays as it is written

  @unit
  Scenario: A caller's variable over the token budget is cut and the output is judged
    Given a judge whose prompt names {{policy}}, sent larger than the evaluator's max tokens
    When it is called with an output, as a guardrail and as an evaluation
    Then the judge reads the output whole and the policy cut keeping its opening and its ending
    And the verdict is the judge's, never a skip that lets the output through
    And the result details name the variable that was cut

  @unit
  Scenario: Variables only too large together cut the largest and keep the rest
    Given a judge whose prompt names three variables, each within the max tokens on its own
    When the three and the output are over the max tokens together
    Then the smallest variables that fit are filled in whole and the largest is cut keeping both ends
    And the output is not cut to make room for them

  @unit
  Scenario: A long variable is cut when the call has no output
    Given a judge whose prompt names {{answer}}, called with an input and no output
    When the answer is larger than the evaluator's max tokens
    Then the judge reads the answer cut keeping its opening and its ending
    And the result details name the variable that was cut

  @unit
  Scenario: A dataset evaluation fills the judge's prompt as the evaluate API does
    Given a judge whose prompt names {{policy}}
    When the entry sent to the dataset evaluation door carries a policy field
    Then the run is handed the policy beside the canonical fields, from the one place both doors read

  @unit
  Scenario: A re-score reads the trace's system instructions as an online run does
    Given a trace whose agent span carries its system instructions
    When a member re-scores it with an LLM judge while the flag is on
    Then the judge in the app reads the same request an online run sends, those instructions included
    And langevals is never called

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

  # --- A judge written as messages ---

  @unit
  Scenario: A judge written as messages sends its turns over the evaluate API and as a guardrail
    Given a project with release_online_evaluations_editor on
    And an online evaluation whose LLM judge is a system message, a user example, an assistant answer and a user message reading {{output}}
    When it is called by its slug over the evaluate API, then as a guardrail
    Then the judge gets the system message as its instructions
    And the user example, the assistant answer and the filled user message as turns, in that order, as an online run sends them

  @unit
  Scenario: A judge written as messages keeps only the role and text of each message
    Given an online evaluation whose saved messages carry a field beside role and text, a tool message and a plain string
    When it is called over the evaluate API
    Then the judge gets the role and text of each system, user or assistant message and nothing else

  @unit
  Scenario: A judge with only a prompt is judged as before
    Given an online evaluation whose LLM judge is a prompt with no messages
    When it is called by its slug over the evaluate API
    Then the judge is asked exactly as for a call that sends that prompt

  @unit
  Scenario: A caller's prompt replaces the saved messages, as it replaces the saved prompt
    Given an online evaluation whose LLM judge is written as messages
    When a call sends its own prompt and no messages
    Then the judge is asked with the prompt the call sent, and none of the saved messages

  @unit
  Scenario: A call that stays on langevals sends the joined prompt and no messages
    Given a project with release_online_evaluations_editor off
    And an online evaluation whose LLM judge is written as messages
    When it is called over the evaluate API or as a guardrail
    Then langevals gets the saved prompt, the messages joined as one text, and no messages field

  @unit
  Scenario: A judge on a decision model keeps reading its prompt, not its messages
    Given an LLM judge written as messages whose model is a decision model
    When it is called over the evaluate API or as a guardrail
    Then its settings keep the prompt and no messages, so the variables checked are the prompt's
