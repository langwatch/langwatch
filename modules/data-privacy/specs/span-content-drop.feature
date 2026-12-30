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
    Given a span whose event and link carry a dropped key
    When the span is stripped
    Then the event's and the link's attributes are removed as well

  @unit
  Scenario: Claude Code's own span attributes follow the categories they hold
    Given a Claude Code span carrying text under names of its own
    When a category that text belongs to is dropped
    Then those attributes are removed from the span and its events
    And the same names on any other service's span are kept

  @unit
  Scenario: A conversation spread over numbered attributes is dropped
    Given a span carrying one message per numbered attribute of a dropped key
    When the span is stripped
    Then every numbered part of that key is removed
    And the numbered parts of a kept key stay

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

  # Tool calls are removed by where they sit, never by what a value looks like (issue 11415).
  @unit
  Scenario: A dropped tools category removes the tool parts of every covered format
    Given a policy dropping tool calls
    When a span carries tool arguments and results in a covered format, beside ordinary text
    Then the arguments and the results are gone from the span and its events
    And the ordinary text beside them stays
    And every type, key, field and event the docs tables name is removed when it holds a value

  @unit
  Scenario: A step marked as a tool loses its input and output
    Given a policy dropping tool calls
    When a step is marked as a tool by LangWatch, OpenInference, Traceloop, OpenTelemetry or the Vercel AI SDK
    Then its input, its output and the content of its message events are removed
    And its name, its type and its timing stay

  @unit
  Scenario: A tool step's answer event loses its message once
    Given a tool step with a gen_ai.choice event holding its result in message
    When the policy drops tool calls, output or both
    Then the message is removed once and counted once
    And the event's other fields stay

  @unit
  Scenario: A model request or answer object loses its tool parts only on a model step
    Given a policy dropping tool calls
    When a model step's input or output holds a request or answer object with tool calls
    Then the tool calls and tool results inside its messages are removed and its text stays
    And the same object on a step that is not a model step is kept whole

  @unit
  Scenario: A project's own value shaped like a tool call is kept whole
    Given a policy dropping tool calls
    When a step that is neither a tool nor a model step carries its own object shaped like a tool call
    Then the object is stored exactly as it arrived
    And a model step's own structured answer or tool definitions are stored exactly as they arrived
    And JSON a person typed in a message event's text is stored exactly as it arrived
    And rows of code typed function or class with their content are stored exactly as they arrived
    And a project's own count named toolInvocations is stored as it arrived

  @unit
  Scenario: Entries without a role are read as tool items only in a model conversation
    Given a policy dropping tool calls
    When a list without roles holds function call items
    Then they are removed under a model message attribute or on a model step
    And they are kept under a plain input on any other step

  @unit
  Scenario: Nothing main removed for tool calls is stored on the branch
    Given a policy dropping tool calls
    When main's tool drop and this one run over every covered format and own-data span
    Then no text main removed is stored, except the own lists main emptied by their shape alone

  @unit
  Scenario: Generated conversations lose what main removed and keep their root and text
    Given a policy dropping tool calls
    And conversations generated from a fixed seed: roles (human, ai, unknown and none included),
      types, parts, refusals, wrappers, numbered turns and entries that are no message, on model,
      tool and other steps
    When main's removal of tool and function turns and this one run over each
    Then every turn main removes for its tool or function role is removed here too, except a
      project's own row that carries no message field
    And the root of a value is never removed or turned into another kind
    And no text outside a tool part is lost

  @unit
  Scenario: A step is typed with its parent, as the stored trace types it
    Given a Mastra model step
    When it has a parent
    Then the drop reads it as a model step, as the stored trace does

  @unit
  Scenario: Captured tool calls leave every format as it arrived
    Given a policy capturing tool calls
    When a span carries tool arguments and results in any covered format
    Then nothing is removed

  @integration
  Scenario: The privacy rule drawer says which tool call formats Dropped covers
    Given the privacy rule drawer
    When tool calls are set to Dropped
    Then a line names the covered shapes, says other shapes can keep tool values, and links to the docs
    And the line is not shown for any other choice

  @unit
  Scenario: A conversation sent as a list loses the turns it loses as JSON text
    Given a policy dropping system and tool content
    When a span or a span event carries its conversation as an OTLP list of messages
    Then the list loses exactly the turns and tool calls the same conversation loses as JSON text
    And the turns that stay keep their numbers and booleans as sent

  @unit
  Scenario: A conversation sent as a list loses its tool calls where its text would
    Given a policy dropping tool calls
    When a span or a span event carries a covered format as OTLP lists and objects
    Then it keeps exactly what the same value keeps as JSON text
    And a repeated role entry naming a tool removes the message, as main's list rule reads it
    And a repeated tool_calls entry goes with the one it repeats, and numbers stay as sent
    And every repeated value entry of a wrapper loses its tool turns
    And an object with many entries of one name is read in one pass
    And a part nested past the depth limit is kept as sent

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
