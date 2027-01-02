Feature: The evaluate API and guardrails run the same LLM judge as online evaluations
  As a LangWatch user
  I want an LLM judge to give the same answer as a guardrail, over the API and online
  So that one evaluator means one thing wherever it runs

  A pass/fail, score or category LLM judge called over the evaluate API, the SDKs, a guardrail, a
  scenario or an experiment runs on the judge in the evaluation module (ADR-238), with the
  evaluator's own model and the project's own provider key. The request and the response keep the
  shape callers parse today. The project's release_guardrails_block_unjudged decides only whether
  a guardrail call that got no verdict passes (ADR-282, ADR-292).

  # --- Routing ---

  @unit
  Scenario: An evaluate call runs the LLM judge in the app
    Given a project with release_online_evaluations_editor on, off, or one whose flag read fails
    When a pass/fail, a score and a category judge are each called over the evaluate API
    Then each is asked through judgeStructured with the model the evaluator names
    And langevals is never called

  @unit
  Scenario: A judge reads the conversation or the expected output its text names
    Given a project with release_online_evaluations_editor off
    When a judge whose prompt or messages name either field is called over the evaluate API
    Then it is asked through judgeStructured with that field

  @unit
  Scenario: A comparison over the evaluate API is not run as an LLM judge
    When a comparison is called over the evaluate API
    Then the comparison judge answers it, and langevals is not called

  # --- Azure, until the NLP service sends what langevals sends (ADR-292) ---

  @unit
  Scenario: A check on an Azure model is still answered by langevals
    Given a project with release_online_evaluations_editor off
    And a check whose model is on Azure, behind a gateway with its own API version and headers
    When an LLM judge, a comparison, a RAGAS check but answer relevancy, or a retired check runs
    Then langevals is asked with the check's own type, data and settings, and the provider's settings
    And no judge is asked in the app

  @unit
  Scenario: A check on Azure runs the same for an online evaluation and a draft
    Given a project with release_online_evaluations_editor off and a judge on an Azure model
    When it runs as an online evaluation, over the evaluate API and as a draft
    Then langevals is asked each time
    And a retired check is prepared with its own settings, not those of the judge it became

  @unit
  Scenario: A retired check on the project's own Azure model reaches langevals when it can
    Given a project with release_online_evaluations_editor off whose own model is on Azure
    When a retired check with no model of its own runs as the judge its id means
    Then langevals is asked when that judge reads only the input, the output and the contexts
    But a judge that reads the expected output is asked through judgeStructured

  @unit
  Scenario: Answer relevancy on an Azure model is judged in the app
    Given an answer relevancy check on an Azure model, saved or the project's own
    When it runs with no embeddings model, or one on Azure
    Then its judge is asked through judgeStructured and langevals is never called

  @unit
  Scenario: A sentiment check never runs on langevals under its own type
    Given a sentiment check on an Azure model, which langevals would answer with embeddings only
    When it runs with or without an embeddings model on Azure
    Then it runs as the category judge it became, as a saved judge of that prompt does

  @unit
  Scenario: An Azure address that ends in the v1 route reaches langevals as its resource
    Given an address on one of Azure's own hosts that ends in /openai or /openai/v1
    When a judge on that provider runs
    Then langevals is given the resource without that ending
    But a gateway, another host and a deployment address are given as they are saved

  @unit
  Scenario: A saved Azure address with a path reaches langevals as it is saved
    Given an Azure address that holds a deployment, a whole call or a version
    And a provider that answers 404 "Resource not found" to the v1 route put behind it
    When a judge on that provider runs
    Then langevals is given the address unchanged and the route is never called

  @unit
  Scenario: A check whose Azure key is missing or refused fails and asks no other model
    Given a check on an Azure model whose provider has no key, or one that Azure refuses
    When it runs on langevals
    Then the run is an error, and no other key and no other provider is used

  @unit
  Scenario: A check saved without a model asks the project's own Azure model on langevals
    Given a project with release_online_evaluations_editor off whose own model is on Azure
    When an online LLM judge or a RAGAS check saved without a model runs
    Then langevals is asked with the project's model filled in

  @unit
  Scenario: A saved judge sends langevals the same request after the upgrade moved it
    Given an LLM judge on Azure that evaluator:move-to-engines and monitor:move-to-queries moved
    When it runs with release_online_evaluations_editor off
    Then langevals gets the prompt, settings and fields it got before the move
    And a retired check saved as a judge goes there too, unless langevals cannot fill its prompt

  @unit
  Scenario: A retired check whose Azure model is turned off runs on the project's own model
    Given a retired check saved with a model of an Azure provider that is turned off
    When it runs as an evaluation or a guardrail
    Then its judge is asked on the project's own model and langevals is not called

  @unit
  Scenario: A check langevals cannot answer the same way is judged in the app
    When a judge runs on Vertex or OpenAI, or on a decision model of Azure
    Or a judge runs on Azure with release_online_evaluations_editor on, and is no guardrail
    Or a judge on Azure has several messages, examples, files, conditions or a setting langevals does not know
    Then it is asked through judgeStructured and langevals is never called

  @unit
  Scenario: A check on Azure is judged in the app where no langevals is set up
    Given a server that names no langevals service
    When a judge on an Azure model runs as an evaluation or a guardrail
    Then it is asked through judgeStructured and langevals is never called

  # --- What the caller reads ---

  @unit
  Scenario: The response keeps the fields callers parse
    When a pass/fail, a score and a category judge are each called over the evaluate API
    Then each response holds the score, passed, label, details and cost, the empty ones as null
    And no token count reaches the caller
    And a category judge with no failing categories passes as a guardrail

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
    Then the evaluation is skipped with "No content to evaluate" and no model is called
    And with release_guardrails_block_unjudged off the guardrail is skipped and passes
    And with release_guardrails_block_unjudged on it does not pass (guardrail-api.feature)

  @unit
  Scenario: A judge model the project did not enable is refused as before
    Given a judge whose model is outside the enabled and custom models of its provider
    When it is called over the evaluate API
    Then the response's hint says the model is not enabled
    And as a guardrail it says passed false with release_guardrails_block_unjudged on, and passed true with it off
    And no judge call is made

  @unit
  Scenario: A guardrail whose judge fails does not pass while the flag is on
    Given a project with release_guardrails_block_unjudged on
    When a guardrail's judge call is refused by the provider, on the guardrail or the evaluate route
    Then the response is an error with the kind and hint the caller reads today, and a code
    And it says passed false, so the request is blocked (ADR-282)

  @unit
  Scenario: A guardrail whose judge has no NLP service blocks and says so
    Given a self-hosted server that names no NLP service
    When a caller runs an LLM judge as a guardrail, on a model langevals does not answer
    Then the answer is an error with passed false whose details say the NLP service is needed
    And the judge is never sent to langevals

  @unit
  Scenario: A guardrail whose judge fails lets the request through as before while the flag is off
    Given a project with release_guardrails_block_unjudged off, or one whose flag read fails
    When a guardrail's judge call is refused by the provider
    Then the response is an error with the kind and hint the caller reads today and no code
    And it says passed true, so the request is not blocked

  @unit
  Scenario: A judge guardrail on a server with no NLP service does not pass
    Given a project with release_guardrails_block_unjudged on, or off
    And a server that names no NLP service, or one whose name does not resolve
    When a guardrail's judge is called, on a model langevals does not answer
    Then the response is an error whose hint says that LLM judges need the NLP service
    And it says passed false, and langevals is not asked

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
    Given a project with release_online_evaluations_editor on or off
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
  Scenario: A judge's prompt is its messages joined, for a model that reads only the prompt
    Given an LLM judge written as messages, saved or sent by the call
    When it is called over the evaluate API or as a guardrail with no prompt of the call's own
    Then its settings hold the messages joined as one text for the prompt, beside the messages

  @unit
  Scenario: A judge on a decision model keeps reading its prompt, not its messages
    Given an LLM judge written as messages whose model is a decision model
    When it is called over the evaluate API or as a guardrail
    Then its settings keep the prompt and no messages, so the variables checked are the prompt's
