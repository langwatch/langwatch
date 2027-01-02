@integration
Feature: Guardrails Drawer
  As a user
  I want to set up guardrails using my evaluators
  So that I can protect users from harmful outputs

  # 5 of 15 scenarios bound to GuardrailsDrawer.test.tsx (Select evaluator,
  # Python async by default, Copy code, Close without saving, API key
  # placeholder). Remaining 10 @unimplemented scenarios:
  # - "Open evaluator list directly from menu": DUPLICATE per manifest of
  #   new-evaluation-menu "New Guardrail opens evaluator list".
  # - "Python async code template": UPDATE per manifest (code uses
  #   langwatch.evaluation.async_evaluate(slug, data={...}, as_guardrail=True),
  #   not langwatch.guardrails.async_evaluate).
  # - "Switch to TypeScript tab" / "Switch to curl tab": UPDATE per manifest
  #   (UI uses NativeSelect dropdown, not tabs; cURL option label is "cURL").
  # - "TypeScript code template": UPDATE (emits LangWatch capitalization +
  #   langwatch.evaluations.evaluate(slug, {data,name,asGuardrail:true})).
  # - "Curl code template": UPDATE (endpoint /api/evaluations/{slug}/evaluate;
  #   body uses as_guardrail/name/data fields).
  # - "Create new evaluator during guardrail setup": DELETE per manifest (no
  #   "Create New Evaluator" button in flow; only EvaluatorListDrawer delegation).
  # - "Evaluator without slug shows ID (fallback)": DELETE per manifest (code
  #   uses literal placeholder "your-evaluator-slug" if missing; no ID fallback).
  # - "Project-specific API endpoint": DELETE per manifest (curl hardcodes
  #   https://app.langwatch.ai; no project-scoped endpoint setting).
  # - "Show evaluator description in drawer": DELETE per manifest (drawer
  #   renders name + slug only via EvaluatorSelectionBox; description never shown).
  # Aspirational pending DELETE/UPDATE rewrites tracked in PR #3458.

  Background:
    Given I am logged in to a project
    And I have at least one evaluator created

  @unimplemented
  Scenario: Open evaluator list directly from menu
    Given I am on the evaluations page
    When I select "New Guardrail" from the menu
    Then the evaluator list drawer should open
    And I should see my existing evaluators

  Scenario: Select existing evaluator for guardrail
    Given I selected "New Guardrail" and the evaluator list is open
    When I select evaluator "PII Check" with slug "pii-check-abc12"
    Then the guardrails drawer should show code integration
    And the code should reference "evaluators/pii-check-abc12"

  Scenario: Every snippet language calls the saved evaluator path
    Given I selected evaluator "PII Check" with slug "pii-check-abc12"
    When I switch through Python (async), Python, TypeScript, Go and cURL
    Then every snippet should call "evaluators/pii-check-abc12"
    And the Go and cURL snippets should post to "/api/evaluations/evaluators/pii-check-abc12/evaluate"
    Because the evaluate route reads a bare slug as a monitor slug and answers 404 "Evaluator not found"

  # The scenarios below need release_online_evaluations_editor, or release_guardrails_block_unjudged
  # (off by default), with which the evaluate route also reads a thread_id (ADR-282).
  Scenario: The snippets send the variables the evaluator reads
    Given release_online_evaluations_editor is on
    And I selected an LLM judge whose prompt names {{output}} and {{order}}
    When I switch through every snippet language
    Then every snippet sends "output" and "order"

  Scenario: An evaluator that reads the conversation is sent a thread
    Given release_online_evaluations_editor and release_guardrails_block_unjudged are on
    And I selected an LLM judge whose prompt names {{conversation}}
    Then every snippet sends the thread's id instead of a conversation
    And it sends the newest message as "input", because a thread holds only stored messages

  Scenario: Without the blocking rule the snippets send the conversation itself
    Given release_online_evaluations_editor is on and release_guardrails_block_unjudged is off
    And I selected an LLM judge whose prompt names {{conversation}}
    Then every snippet sends "conversation" as a list of turns, each with an input and an output
    And it sends no thread's id, which the evaluate route does not read

  Scenario: With only the blocking flag on the snippets send the variables too
    Given release_online_evaluations_editor is off and release_guardrails_block_unjudged is on
    And I selected an LLM judge whose prompt names {{output}}
    Then every snippet sends "output", because a call that leaves it out does not pass

  Scenario: A Deterministic evaluator shows why it cannot be a guardrail
    Given release_online_evaluations_editor is on
    When I select a Deterministic evaluator
    Then the drawer says it cannot be a guardrail and shows no code

  Scenario: Python code shows async by default
    Given the guardrails code block is displayed
    Then the Python tab should be active by default
    And the code should use async/await pattern
    And the code should show the langwatch SDK usage

  @unimplemented
  Scenario: Python async code template
    Given I selected an evaluator with slug "safety-check-xyz99"
    Then the Python code should include:
      """
      import langwatch

      await langwatch.guardrails.async_evaluate(
          evaluator="evaluators/safety-check-xyz99",
          input=user_input,
          output=llm_output
      )
      """

  @unimplemented
  Scenario: Switch to TypeScript tab
    Given the guardrails code block is displayed
    When I click "TypeScript" tab
    Then TypeScript code should be shown
    And it should use the langwatch TypeScript SDK

  @unimplemented
  Scenario: TypeScript code template
    Given I selected an evaluator with slug "safety-check-xyz99"
    When I switch to TypeScript tab
    Then the code should include:
      """
      import { Langwatch } from "langwatch";

      const langwatch = new Langwatch();

      await langwatch.guardrails.evaluate({
          evaluator: "evaluators/safety-check-xyz99",
          input: userInput,
          output: llmOutput
      });
      """

  @unimplemented
  Scenario: Switch to curl tab
    Given the guardrails code block is displayed
    When I click "curl" tab
    Then curl example should be shown
    And it should show the raw API endpoint

  @unimplemented
  Scenario: Curl code template
    Given I selected an evaluator with slug "safety-check-xyz99"
    When I switch to curl tab
    Then the code should include:
      """
      curl -X POST https://app.langwatch.ai/api/guardrails/evaluators/safety-check-xyz99/evaluate \
        -H "X-Auth-Token: $LANGWATCH_API_KEY" \
        -H "Content-Type: application/json" \
        -d '{"input": "user input", "output": "llm output"}'
      """

  Scenario: Copy code to clipboard
    Given the guardrails code block is displayed
    When I click the copy button
    Then the code should be copied to clipboard
    And a success feedback should appear

  Scenario: Close without saving
    Given the guardrails code is displayed
    When I click "Close"
    Then the drawer should close
    And no monitor should be created
    Because guardrails are code-based, not stored as monitors

  @unimplemented
  Scenario: Create new evaluator during guardrail setup
    Given the evaluator list is open for guardrail setup
    When I click "Create New Evaluator"
    Then I should be able to create a new evaluator
    When I save the new evaluator
    Then I should return with the new evaluator selected
    And the code block should show the new evaluator's slug

  @unimplemented
  Scenario: Evaluator without slug shows ID (fallback)
    Given I have an old evaluator without a slug (legacy)
    When I select this evaluator
    Then the code should use the evaluator ID as fallback
    Or a warning should suggest generating a slug

  @unit
  Scenario: Variables get names each language accepts
    Given an evaluator that reads "class", and two variables that would share a name
    When the code is shown in Python, TypeScript or Go
    Then each variable has its own parameter name that the language accepts
    And the request still sends the variables under their own names

  @unit
  Scenario: The snippets read a judge that is written as messages
    Given a judge whose settings hold both messages and a prompt
    And release_guardrails_block_unjudged is on
    When the code is shown
    Then it sends the variables the messages name, not the prompt's
    And it sends the thread's id when the messages name {{conversation}}

  @unit
  Scenario: The snippets send the newest message beside the thread
    Given a judge whose prompt names {{conversation}}
    And release_guardrails_block_unjudged is on
    When the code is shown
    Then it sends "input" beside the thread's id
    And it adds no "input" when the prompt already names {{input}} or {{output}}

  @unit
  Scenario: The Go and curl examples treat an error status as an error, not a failed guardrail
    Given the guardrail code in Go or curl, in the guardrails drawer or the evaluator's manual integration
    When LangWatch answers with an error status (4xx or 5xx), such as 504 evaluation_response_timeout
    Then the Go example returns an error with the status before it reads passed
    And the curl example exits with an error and prints the answer

  Scenario: API key placeholder in code
    Given the guardrails code block is displayed
    Then the code should include a placeholder for the API key
    And it should reference the environment variable LANGWATCH_API_KEY

  Scenario: Project-specific API endpoint
    Given my project has a custom API endpoint
    When the code block is displayed
    Then the endpoint in curl should reflect the project settings
    And the code is drawn with Shiki highlighting in the shared code window

  @unimplemented
  Scenario: Show evaluator description in drawer
    Given I selected an evaluator with description "Checks for PII"
    Then the guardrails drawer should show the evaluator name
    And the description should be visible for context
