Feature: A feature's own prompt gets a schema-shaped answer on any provider
  Scenario generation, the trace AI query and Describe it ask for an object through
  `ModelProviderApi.generateStructured`. The schema travels as a tool call (ADR-236), forced where
  the model accepts that, because some providers refuse a JSON response format. A model known to
  refuse tools is asked for JSON in words at once; one whose server turns out to is asked once more.

  @unit
  Scenario: The answer comes back through a forced tool call
    Given a model that takes a forced tool call
    When a feature asks for a structured answer
    Then the model is offered one answer tool and required to call it
    And the call carries no JSON response format
    And the feature gets the parsed answer from one provider call

  @unit
  Scenario: Claude on Bedrock answers through the tool and is never sent a JSON response format
    Given a Claude model on Bedrock, which refuses a JSON response format
    When a feature asks for a structured answer
    Then the feature gets the parsed answer from one provider call

  @unit
  Scenario: A Claude model that refuses a forced tool is asked to call it instead
    Given Claude Opus 5.5, Sonnet 5.5 or a later release of either, on Anthropic or Bedrock
    When a feature asks for a structured answer
    Then the model is offered the answer tool and told in the system turn to call it
    And the feature gets the parsed answer from one provider call

  @unit
  Scenario: An OpenAI model that refuses tools while it reasons is asked for JSON at once
    Given an OpenAI model that reasons and cannot stop, such as GPT-6.2 Sol
    When a feature asks for a structured answer
    Then the only call asks for JSON in the system turn, with the schema written out
    And it carries no tools and no JSON response format

  @unit
  Scenario: A model that refuses tools is asked once more for JSON
    Given a self-hosted model whose server refuses tools or a forced tool choice
    When a feature asks for a structured answer
    Then the second call asks for JSON in the system turn, with the schema written out
    And it carries no tools and no JSON response format, which some of those models refuse too
    And the feature gets the parsed answer

  @unit
  Scenario: A model that answers in prose instead of calling the tool is asked once more for JSON
    Given a self-hosted model whose server ignores tools and answers in prose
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
    Given a model that refuses tools and wraps its JSON in reasoning, prose or a code fence
    When a feature asks for a structured answer
    Then the feature gets the parsed answer

  @unit
  Scenario: A refusal is logged without what the model was sent
    Given a model that refuses tools
    When a feature asks for a structured answer
    Then the log names the project, the feature, the model and the refusal's status
    And it holds nothing of the prompt or the system turn

  @unit
  Scenario: The JSON attempt happens once
    Given a self-hosted model whose server refuses tools
    When its JSON answer fails too
    Then the feature gets that failure after two provider calls

  @unit
  Scenario: Any other failure is not asked again as JSON
    Given a provider that refuses the call for another reason, such as a bad key or a long prompt
    When a feature asks for a structured answer
    Then the feature gets the provider's failure
    And no JSON call is sent

  @unit
  Scenario: An OpenAI reasoning model turns reasoning off for the answer tool
    Given an OpenAI model whose catalogue entry says reasoning can be turned off
    When a feature asks for a structured answer
    Then the call carries reasoning effort none, since those models refuse tools with any other effort
