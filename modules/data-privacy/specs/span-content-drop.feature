Feature: Dropping span content a project asked never to store

  A project can set a content category — input, output, system instructions,
  tool calls — to `drop`, or write custom attribute rules. The drop runs at
  ingestion, before the event is made immutable, and it is the only chance:
  nothing downstream can take back a value that was written.

  Two markers are the only evidence the pass ran, because the original span is
  never stored. Their attribute names are therefore a wire format between the
  process that wrote the span and every reader of it.

  @unit
  Scenario: The drop catalog is pinned key for key
    Given the built-in content key catalog
    When a category is dropped
    Then every key in that category's set is stripped
    And a key missing from the set is content the customer asked to remove and that was stored anyway

  @unit
  Scenario: Every content category has a key set
    Given the four content categories
    When the catalog is read
    Then each category names its keys

  @unit
  Scenario: Metadata keys are never droppable
    Given a project that dropped every content category
    When its spans are stored
    Then tokens, cost, model, latency, ids, names and status survive

  @unit
  Scenario: The chat-array keys are exactly input plus output
    Given a conversation stored under an input or output key
    When a role-based category is dropped
    Then the role strip walks that key

  @unit
  Scenario: The drop markers are a wire format
    Given a span whose content was dropped
    When a reader looks for the evidence
    Then the two marker attribute names and the twenty-key cap are exactly as the read path expects

  @unit
  Scenario: A dropped category removes every key in its set
    Given a policy dropping the input category
    When a span carrying input keys is stripped
    Then those keys are removed and the metadata keys stay

  @unit
  Scenario: The drop marker names the dropped categories in catalog order
    Given a policy dropping more than one category
    When a span is stripped
    Then the marker lists them comma-joined in the catalog's own order

  @unit
  Scenario: A span event's attributes are dropped too
    Given a span whose event carries a dropped key
    When the span is stripped
    Then the event's attribute is removed as well

  @unit
  Scenario: A dropped system category strips system turns from the conversation
    Given a policy dropping system instructions
    When the captured conversation still carries a system turn
    Then the turn is removed, because canonicalisation would otherwise re-derive the attribute from it

  @unit
  Scenario: A dropped tools category strips tool turns and assistant tool_calls
    Given a policy dropping tool calls
    When the captured conversation carries tool turns, function turns and assistant tool_calls
    Then all of them are removed and the other turns are kept

  @unit
  Scenario: A dropped tools category strips tool parts and blocks from messages
    Given a policy dropping tool calls
    When a model or agent step's messages carry tool calls and results as OTel GenAI parts, Pydantic AI history, Vercel AI SDK blocks or Anthropic blocks
    Then the tool parts are removed with their arguments and results
    And a turn left with nothing is removed, while text, reasoning and other parts are kept

  @unit
  Scenario: A turn keeps its text when its tool parts are removed
    Given a policy dropping tool calls
    When a turn holds text in one field and only tool parts in another
    Then the tool parts are removed and the turn keeps its text

  @unit
  Scenario: A dropped tools category strips tool content from every known message shape
    Given a policy dropping tool calls
    When tool content arrives in Bedrock blocks, a lone message, response choices, wrapped messages, a bare list of blocks, a Vercel AI SDK response, function call items or a legacy function call
    Then the tool's arguments and results are removed and the text beside them is kept

  @unit
  Scenario: A dropped tools category strips a message held inside a wrapper object
    Given a policy dropping tool calls
    When a lone message, a list of messages or response choices sit inside an object's value, or a lone message inside its message field
    Then the tool calls and tool turns are removed and the text beside them is kept

  @unit
  Scenario: A list entry without a role is never deleted for its tool field
    Given a policy dropping tool calls
    When a list holds entries with no role and a field named like a tool call list
    Then the field is removed only when its entries look like tool calls
    And every entry is kept with its other fields

  @unit
  Scenario: A row that only shares a type or role with tool content is kept
    Given a policy dropping tool calls
    When a list entry without a role has a tool block's type, or a lone object has the role "tool"
    And neither names a tool call id
    And the entry has no name beside arguments, and no id beside an input, arguments, result, response or output
    Then the value is left exactly as it arrived

  @unit
  Scenario: Ordinary JSON that shares a key name with a message is left alone
    Given a policy dropping tool calls
    When a captured value is JSON that is not a chat message
    Then the value is left exactly as it arrived

  @unit
  Scenario: A dropped tools category strips flattened tool calls and tool messages
    Given a policy dropping tool calls
    When a model step carries its messages as flattened attributes
    Then the tool calls and the content of tool messages are removed
    And the role of each message and the content of the other messages are kept

  @unit
  Scenario: A dropped tools category strips tool blocks from message events
    Given a policy dropping tool calls
    When a model step's message event carries tool blocks beside text, under any key message events use for content
    Then the tool blocks are removed and the text is kept

  @unit
  Scenario: A dropped tools category strips tool call attributes from message events
    Given a policy dropping tool calls
    When a model step's message event carries its tool calls as attributes of their own
    Then those attributes are removed and the event's text and role are kept

  @unit
  Scenario: Dropping only system instructions reaches no further than a conversation list
    Given a policy dropping system instructions and not tool calls
    When a system turn sits in a lone message, in an object's messages, message or choices, in Pydantic AI history or in a message event
    Then the value is left exactly as it arrived

  @unit
  Scenario: Dropping tool calls as well does not widen the system drop
    Given a policy dropping both system instructions and tool calls
    When a value holds system and tool turns
    Then its tool turns are removed
    And its system turns are removed only where a system drop alone removes them

  @unit
  Scenario: Hiding tool calls when content is read leaves a lone object whole
    Given a reader who may not see tool calls
    When a stored value is a lone object, or an object around messages or choices
    Then the value is shown exactly as it was stored
    And tool turns and tool_calls in a conversation list are still hidden

  @unit
  Scenario: A conversation with no tool part is stored byte for byte
    Given a policy dropping tool calls
    When a conversation carries no tool turn, tool call or tool part
    Then the value is left exactly as it arrived

  @unit
  Scenario: Tool parts are stored when nothing is dropped
    Given a policy dropping nothing
    When a conversation carries tool parts
    Then the value is left exactly as it arrived

  @unit
  Scenario: A dropped tools category strips a tool step's input and output
    Given a policy dropping tool calls
    When a tool step is stripped, with the keys sent by LangWatch, OpenInference, Traceloop, Vercel AI SDK, OpenTelemetry GenAI, Google ADK, Mastra, Claude Code, Strands, GitHub Copilot, Copilot Studio and Genie, pi, the Langy worker or Pydantic AI
    Then its arguments and result are removed, on the span and on its events
    And the commands it ran and the file paths it touched are removed
    And its tool name, ids, type, timings, token counts and `gen_ai.tool.definitions` are kept, while `tool.parameters` is removed because it may hold arguments or a schema

  @unit
  Scenario: A dropped tools category strips tool content keys from any span
    Given a policy dropping tool calls
    When a span that is not a tool step carries a tool's arguments or result
    Then those keys and the content of tool message events are removed
    And the span's own input and output are kept

  @unit
  Scenario: A tool's result on a model or agent step's events is removed
    Given a policy dropping tool calls
    When a span that is not a tool step carries a tool's result on one of its events
    Then the tool's result is removed from the event
    And the model's own answer on that event is kept

  @unit
  Scenario: A span with an explicit type that is not tool keeps its input and output
    Given a policy dropping tool calls
    When a span declares itself an llm, agent, chain, guardrail or module step and also names a tool
    Then its input and output are kept

  @unit
  Scenario: Other steps of the same trace keep their input and output
    Given a policy dropping tool calls
    When a tool step and an llm step of one trace are stripped
    Then only the tool step loses its input and output

  @unit
  Scenario: A tool step is unchanged while tool calls are not dropped
    Given a policy that captures or restricts tool calls
    When a tool step is stripped
    Then no attribute is removed and no marker is stamped

  @unit
  Scenario: Dropping only input or output leaves a tool step's other content
    Given a policy dropping only the input or only the output category
    When a tool step is stripped
    Then only that category's keys are removed

  @unit
  Scenario: The drop and trace canonicalisation agree on what a tool step is
    Given a span carrying one of the signals an SDK uses to mark a step's type
    When the drop and trace canonicalisation each read it
    Then both call it a tool step, or neither does, except for a Mastra tool run without any type

  @unit
  Scenario: A Strands tool step known only by its scope loses its content
    Given a policy dropping tool calls
    When a span under a Strands scope runs a tool and declares itself an agent step
    Then its input and output are removed, because the trace shows it as a tool step

  @unit
  Scenario: An AI SDK model step declared as a tool keeps its answer
    Given a policy dropping tool calls
    When a span the AI SDK names as a model call declares itself a tool step
    Then its input and output are kept, because the trace shows it as an llm step

  @unit
  Scenario: A Mastra tool run without a Mastra type loses its input and output
    Given a policy dropping tool calls
    When a span under a Mastra scope runs a tool and declares no type
    Then its input and output are removed, although the trace shows it as a plain span, because dropping is safer

  @unit
  Scenario: A value that is not a conversation is left untouched
    Given a chat-array key whose value is not valid JSON
    When a role-based category is dropped
    Then the value is left exactly as it arrived and nothing throws

  @unit
  Scenario: Custom attribute rules drop by wildcard and name the keys
    Given a custom attribute rule with a wildcard
    When matching attributes are stripped
    Then the second marker lists the dropped key names and never their values

  @unit
  Scenario: The dropped-keys marker is capped
    Given more dropped keys than the cap
    When the marker is stamped
    Then it lists at most twenty of them

  @unit
  Scenario: A restrict rule is not a drop rule
    Given a custom attribute rule set to restrict
    When a span carrying the attribute is stripped
    Then the attribute is kept, because restrict is a read-time rule

  @unit
  Scenario: A policy with no drop leaves the span exactly as it arrived
    Given a policy dropping nothing
    When a span is stripped
    Then no attribute is removed and no marker is stamped

  @unit
  Scenario: The policy is resolved for the ingesting project
    Given a span ingested for a project
    When the drop runs
    Then the project's own resolved policy is the one applied

  @unit
  Scenario: A policy that cannot be resolved fails open
    Given a policy resolution that fails
    When the drop runs
    Then the span keeps its content and the failure is logged
    And the content stays subject to read-time visibility

  @unit
  Scenario: With enforcement off nothing is dropped and no policy is read
    Given native policy enforcement is off
    When the drop runs
    Then no policy is resolved and the span is stored whole

  @unit
  Scenario: The content drop composes from the policy service alone
    Given a booted data-privacy module with no peer behind it
    When a peer asks it to drop a span's content
    Then the module answers from its own policy service

  @unit
  Scenario: The composed path removes a dropped category's content
    Given the booted data-privacy module and a project whose policy drops input
    When a span is dropped through its API
    Then the content is gone and the marker explains it

  @unit
  Scenario: A peer drops a span's content through the data-privacy API
    Given the project's policy drops input content
    When a peer hands a span to the data-privacy API's content drop
    Then the dropped category is reported
    And the span carries the dropped-category marker

  @unit
  Scenario: The enforcement switch set to off leaves a peer's span whole
    Given the deployment sets data-privacy enforcement to "off"
    And the project's policy drops input content
    When a peer hands a span to the data-privacy API's content drop
    Then nothing is dropped and the span is unchanged

  @integration
  Scenario: The privacy rule drawer says what dropping tool calls covers
    Given the privacy rule drawer
    When tool calls are set to "Dropped"
    Then a line under that row says the drop reaches common formats and some can still keep tool values
    And it links to the data privacy documentation in a new tab
    And the line is absent for restricted tool calls and for dropped input
