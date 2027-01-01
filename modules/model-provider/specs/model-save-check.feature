Feature: A new save on a stopped model is refused, and one that stops soon is warned about
  As someone who creates evaluators, prompts, scenarios and online evaluations from code
  I want to hear that a model no longer answers when I save it
  So that I do not find out from the errors of every run after it

  # Every public door asks the same operation of the model provider module: the REST API, and the
  # CLI, the MCP server and the SDKs, which call it. Workflows have no public door that names a
  # model. The product's own editors do not offer a stopped model and mark a saved one.
  # A prompt is never refused: many run in the customer's own code, at an address we do not know.

  @unit
  Scenario: A new save on a model that was shut down is refused
    Given OpenAI shut GPT-5 down on 11 December 2026
    When something new is saved on it after that day
    Then the save is refused with the code "model_shut_down"
    And the answer names the model, the day and a model to use instead
    And so is a save on a stopped model that left our model list

  @unit
  Scenario: A prompt saved on a model that was shut down carries a warning
    Given OpenAI shut GPT-5 down on 11 December 2026
    When a prompt is saved on it after that day
    Then the save goes through
    And it warns "GPT-5 shut down on 11 December 2026. Pick another model, for example openai/gpt-6.2-sol."
    And the warning has the code "model_shut_down", the day and the model to use instead

  @unit
  Scenario: A new save on a model that shuts down within 30 days carries a warning
    Given OpenAI shuts GPT-4.1 mini down on 14 January 2027
    When something new is saved on it on 23 December 2026
    Then the save goes through
    And it warns "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then, for example openai/gpt-6-luna."
    And a model with no date near answers no warning

  @unit
  Scenario: An item keeps the model it already has
    Given an item saved on GPT-5 before OpenAI shut it down
    When it is saved again on GPT-5
    Then nothing is refused and nothing is warned about
    But changing another item to GPT-5 is refused

  @unit
  Scenario: Only the provider's own API is judged
    Given a model that OpenAI shut down
    When the project calls it at an address of its own, or an admin added it as a custom model
    Then a new save on it goes through with no warning
    And so does the same model at Azure or Amazon Bedrock, which keep their own dates
    But a regional address of OpenAI is still OpenAI's
    And so it is when saving that address added the model as a custom one

  @unit
  Scenario: The provider row that serves the model decides
    Given a stopped model that only another provider row of the organisation lists as a custom one
    When something new is saved on it
    Then the save goes through, as a run calls that row
    But it is refused when the project's own row has the model built in, as a run stays there
    And a custom model or an address of its own is found under any spelling of the id

  @unit
  Scenario: A model is judged by what it is, however its id is written
    Given a model that was shut down
    When something new names it with dots, with its provider's other name, with the day of its
      release at Anthropic, or as a batch model
    Then the save is refused, and the answer names the model as it was written
    But an item that has the model already keeps it in any of those spellings

  @unit
  Scenario: The model to use instead is one still offered
    When the replacement of every chat model with a shutdown date is read
    Then it is in the catalogue and its provider has announced no shutdown for it
    And only a few models have no replacement

  @unit
  Scenario: The models of an online evaluation are read where a run reads them
    Given parameters that name a model at the top level, in nested settings or not at all
    When the models they name are read
    Then only the ones at the top level are found, which a run calls

  @integration
  Scenario: The evaluators API checks a new model
    When an evaluator is created on a stopped model, or changed to one
    Then it answers 422 "model_shut_down" and saves nothing
    And one created on a model that stops soon is saved, with the warning in the answer
    And renaming an evaluator that runs on a stopped model goes through

  @integration
  Scenario: The prompts API checks a new model
    When a prompt is created, updated or synced with a model that stops soon
    Then it is saved, with the warning in the answer
    And saving a prompt that already had the model says nothing

  @integration
  Scenario: The prompts API saves a prompt on a stopped model and warns about it
    When a prompt is created, updated or synced with a stopped model it did not have
    Then it answers 200 and the prompt is stored with that model
    And the answer carries the warning

  @integration
  Scenario: A sync that writes nothing says nothing of the model
    When a prompt is synced and nothing changed, or both sides changed
    Then it answers "up_to_date" or "conflict" as before, whatever model the file names

  @integration
  Scenario: Only the model an evaluator runs is judged
    When an evaluator is created with a stopped model left beside the settings that name another
    Then it is saved
    And so is one whose only model is beside its settings, which creation never reads
    But a stopped model in those settings is refused

  @integration
  Scenario: The scenarios API checks a new judge or simulator model
    When a scenario is created with, or changed to, a stopped judge or simulator model
    Then it answers 422 "model_shut_down" and saves nothing
    And one saved on a model that stops soon carries the warning in the answer
    And editing a scenario that already had the model goes through

  @integration
  Scenario: The monitors API checks a new model
    When an online evaluation is created with, or changed to, a stopped model in its parameters
    Then it answers 422 "model_shut_down" and saves nothing
    And one saved on a model that stops soon carries the warning in the answer
    And switching off one that already had the model goes through

  @integration
  Scenario: Turning templates on checks the models the request names
    When online evaluations are turned on from templates with a stopped model
    Then it answers 422 "model_shut_down" and creates nothing
    And with a model that stops soon they are created, with the warning in the answer

  @integration
  Scenario: A change to an item that does not exist says so, whatever its model
    When a prompt or an online evaluation that does not exist is changed to a stopped model
    Then it answers 404

  @unit
  Scenario: The CLI prints the warning of a save
    Given a command whose answer carries a warning about its model
    When its result is printed for a person
    Then the warning is on stderr after the result
    And the command ends with exit code 0, also when the model was shut down already
    And with --json it is in the output, as the API answered it
    But when --json names fields without it, or --jq drops it, it is on stderr

  @unit
  Scenario: The MCP tools pass the warning on
    Given a create or an update tool whose answer carries a warning about its model
    When the tool answers
    Then its text ends with the warning

  @unit
  Scenario: The model a new prompt file of the CLI starts with has no shutdown date
    When "langwatch prompt create" writes a prompt file
    Then its provider has announced no shutdown for the model in it
