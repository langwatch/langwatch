Feature: A feature's own prompt gets a schema-shaped answer on any provider
  Scenario generation and the trace AI query ask for an object through
  `ModelProviderApi.generateStructured`. Providers that take a JSON response format are asked for
  JSON. Anthropic and Bedrock are not sent one, because the gateway refuses it there: the schema
  travels as a tool the model has to call (ADR-236).

  @unit
  Scenario: OpenAI, Gemini and the other providers are asked for JSON
    Given a model on a provider that takes a JSON response format
    When a feature asks for a structured answer
    Then the call carries the JSON response format and no tool

  @unit
  Scenario: The answer comes back through a forced tool call
    Given a model on Bedrock that takes a forced tool call
    When a feature asks for a structured answer
    Then the model is offered one answer tool and required to call it
    And the call carries no JSON response format
    And the feature gets the parsed answer from one provider call

  @unit
  Scenario: Claude is never sent a JSON response format
    Given a Claude model on Anthropic or Bedrock, which refuses a JSON response format
    When a feature asks for a structured answer
    Then the feature gets the parsed answer from one provider call

  @unit
  Scenario: A Claude model that refuses a forced tool is asked to call it instead
    Given Claude Opus 5.5, Sonnet 5.5 or a later release of either, on Anthropic or Bedrock
    When a feature asks for a structured answer
    Then the model is offered the answer tool and told in the system turn to call it
    And the feature gets the parsed answer from one provider call

  @unit
  Scenario: A model that refuses the tool is asked once more for JSON
    Given a Bedrock model that refuses tools or a forced tool choice
    When a feature asks for a structured answer
    Then the second call asks for JSON in the system turn, with the schema written out
    And it carries no tools and no JSON response format
    And the feature gets the parsed answer

  @unit
  Scenario: A model that answers in prose instead of calling the tool is asked once more for JSON
    Given a model that ignores the tool and answers in prose
    When a feature asks for a structured answer
    Then the second call asks for JSON in the system turn and carries no tools
    And the feature gets the parsed answer

  @unit
  Scenario: A reply cut short is not asked again as JSON
    Given a model whose reply hits its length limit or a content filter before it calls the tool
    When a feature asks for a structured answer
    Then the feature gets a failure and no JSON call is sent

  @unit
  Scenario: The JSON is read out of the text around it
    Given a model that refuses the tool and wraps its JSON in reasoning, prose or a code fence
    When a feature asks for a structured answer
    Then the feature gets the parsed answer

  @unit
  Scenario: A provider asked for JSON may answer with text around it
    Given a model asked for a JSON response format that wraps its JSON in prose or a code fence
    When a feature asks for a structured answer
    Then the feature gets the parsed answer from one provider call

  @unit
  Scenario: An object in reasoning cut short is not the answer
    Given a reply that ends while the model is still thinking, with an object among its thoughts
    When a feature asks for a structured answer
    Then the feature gets a failure, not that object

  @unit
  Scenario: A refusal is logged without what the model was sent
    Given a model that refuses the tool
    When a feature asks for a structured answer
    Then the log names the project, the feature, the model and the refusal's status
    And it holds nothing of the prompt or the system turn

  @unit
  Scenario: The JSON attempt happens once
    Given a model that refuses the tool
    When its JSON answer fails too
    Then the feature gets that failure after two provider calls

  @unit
  Scenario: Any other failure is not asked again as JSON
    Given a provider that refuses the call for another reason, such as a bad key or a long prompt
    When a feature asks for a structured answer
    Then the feature gets the provider's failure
    And no JSON call is sent

  @unit
  Scenario: An answer outside the schema fails by the way it was asked for
    Given a model whose answer is prose, or an object the schema refuses
    When a feature asks for a structured answer
    Then a provider asked for JSON fails with the AI library's NoObjectGeneratedError
    And Anthropic and Bedrock, asked through the tool, fail with a Zod error
