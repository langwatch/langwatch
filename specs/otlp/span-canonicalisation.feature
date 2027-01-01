Feature: Every supported instrumentation canonicalises to the same span shape

  Traces arrive from nine different instrumentation vendors. Whichever one
  produced a span, canonicalisation must yield the same model, input, output
  and token counts — and a span nothing recognises must still be kept.

  # otlp-trace-request.service.ts, otlp-attribute-flattening.service.ts,
  # openinference-, logfire-, mastra-, haystack-, spring-ai-, langwatch-,
  # legacy-otel-, copilot-, fallback-canonicaliser.service.ts,
  # canonical-extraction.rules.ts, span-status.service.ts, gen-ai-span.service.ts,
  # span-record-identity.service.ts

  @unit @unimplemented
  Scenario: A span from each supported instrumentation canonicalises to the same shape
    Given one LLM call captured by each supported instrumentation
    When each span is canonicalised
    Then every one yields the same model, input, output and token counts

  @unit
  Scenario: A span following the OTel GenAI semantic conventions canonicalises its model and response metadata
    Given a span carrying OTel GenAI semantic-convention attributes
    When the span is canonicalised
    Then its operation, provider, model and response metadata are preserved

  @unit
  Scenario: OTel GenAI agent and tool spans are typed by their operation
    Given spans from an instrumentation no vendor canonicaliser claims
    When a span with gen_ai.operation.name invoke_agent or execute_tool is canonicalised
    Then the invoke_agent span is typed agent and the execute_tool span is typed tool
    And neither is typed llm, even when it names a model or an agent
    And a failed tool span keeps its error

  @unit
  Scenario: The AI SDK 7 step span is typed as a chain, not a model call
    Given spans from AI SDK 7, which wraps each model call and its tools in a step span
    When a span with gen_ai.operation.name agent_step is canonicalised
    Then it is typed chain
    And an embeddings span that names a model stays typed llm

  @unit
  Scenario: A GenAI blob part adds no text to a message
    Given an AI SDK 7 user message with a text part and a blob part whose bytes were not stored
    When the message's text is read
    Then the text is the text part alone, with no base64 in it
    And a text file whose plain text AI SDK 7 sends as it is still adds that text

  @unit
  Scenario: A system message later in the conversation stays in the input messages
    Given a chat input that opens with a system prompt and carries a later system turn with retrieved passages
    When the span is canonicalised
    Then the opening system prompt moves to gen_ai.system_instructions
    And the later system turn stays in gen_ai.input.messages
    And a reader that restores the system prompt still restores it, and takes the passages for no prompt

  @unit @unimplemented
  Scenario: A span from an unrecognised instrumentation is kept, not dropped
    Given a span carrying attributes no canonicaliser claims
    When it is ingested
    Then it is stored with its attributes intact and no type inferred

  @unit @unimplemented
  Scenario: Two canonicalisers claiming one span resolve to one deterministic winner
    Given a span carrying attributes from two instrumentations
    When it is canonicalised
    Then the same canonicaliser wins on every run

  @unit @unimplemented
  Scenario: An OTLP request with a malformed span rejects that span and keeps the rest
    Given an export carrying one unparseable span among valid ones
    When it is ingested
    Then the valid spans are stored and the export is not rejected wholesale

  @unit @unimplemented
  Scenario: A flattened array attribute round-trips to the array it came from
    Given an attribute the SDK flattened into indexed keys
    When the request is parsed
    Then the original array is reconstructed in order

  @unit
  Scenario: Flattened array-pattern attributes reconstruct into objects
    Given attributes flattened into consecutive indexed keys
    When the attributes are normalized
    Then they reconstruct into the same array of objects

  @unit @unimplemented
  Scenario: A span with an error status carries that status into the trace summary
    Given a span reporting an error status with a message
    When the trace is summarised
    Then the trace reads as errored and names the message
