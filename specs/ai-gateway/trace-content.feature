Feature: Per-key trace content, so a key's traces can leave out message bodies
  As an operator minting a virtual key for calls that carry personal data
  I want to set the key's trace content to "structural"
  So that its traces keep timings, tokens, cost, status and model but never a prompt or an answer

  # Today every key exports the prompt and completion bodies into its trace
  # project. A "structural" key keeps the span and drops only the two message
  # attributes, the same cut the Langy mirror's structural tier makes. The
  # default stays "content", so no existing key changes. ADR-223 v17 sets it on
  # both sign-up screening keys.

  @unit
  Scenario: A key's config takes the trace content setting
    Given a virtual key config with traceContent "structural"
    When the config is parsed
    Then it reads traceContent "structural"
    And a config without the field reads "content"
    And a config patch may set it without touching any other section

  @unit
  Scenario: The gateway bundle carries the key's trace content
    Given a virtual key whose config sets traceContent "structural"
    When the control plane materialises the key's gateway config
    Then the bundle carries trace_content "structural"

  @unit
  Scenario: The gateway reads the trace content off the bundle
    Given a control plane config payload with trace_content "structural"
    When the gateway decodes it
    Then the key's bundle config says structural

  @unit
  Scenario: A structural key's span carries no message bodies
    Given a key whose trace content is "structural"
    When a chat call through it completes
    Then the customer span carries the model, the token usage, the cost and the status
    And it carries neither gen_ai.input.messages nor gen_ai.output.messages
    And an answer with no output tokens is still not dropped as an empty probe

  @unit
  Scenario: A key with content trace content keeps its message bodies
    Given a key whose trace content is "content" or unset
    When a chat call through it completes
    Then the customer span carries gen_ai.input.messages and gen_ai.output.messages as before

  @unit
  Scenario: The pipeline hands the key's trace content to the span
    Given a key whose bundle config says structural
    When a call through it completes or fails
    Then the closed span's parameters carry the structural trace content
