Feature: Custom session attributes on coding agent cost
  One long-lived coding agent session can talk in many places at once: several
  Kanban conversations, Laze channels, threads and direct messages. The person
  paying for it wants to see which of those places spent the tokens.

  A tool that hands the session a message declares custom attributes for the
  turns that follow, such as kanban.conversation or laze.channel. The declaration
  rides the langwatch.session_context record as langwatch.session.attributes, a
  JSON object string, with langwatch.session.attributes.from_prompt when the
  prompt hook made it. LangWatch keeps each declaration as a row of its own in
  coding_agent_session_events. The coding_session_events LangWatchQL view works
  out, when it is read, which declaration each row falls under and exposes its
  set as the Attributes map, so a row written before its turn's declaration
  still gets the set, and a dashboard widget can group cost by it. A prompt
  hook's declaration starts at its turn's prompt when it arrives within 30
  seconds of it; a later one starts at its own time.

  Background:
    Given a coding agent session reporting telemetry to LangWatch

  @unit
  Scenario: A declaration is kept as a row of its own
    Given the prompt hook declared kanban.conversation "swift-otter"
    When the declaration is contributed
    Then it becomes a prompt_attributes_declared row carrying that set
    And a session context record with no attributes becomes no row

  @integration
  Scenario: A turn's first rows carry the set its prompt hook declared
    Given the prompt hook declares a set a moment after the prompt was submitted
    And the prompt's own row and the turn's first model call were written before the declaration
    When coding_session_events is read
    Then both rows carry the set the hook declared for their turn
    And a declaration never reaches back to a prompt an earlier declaration already followed

  @integration
  Scenario: A row no declaration governs keeps the set stored on it
    Given a model call written with a set stamped on it and no declaration in its session
    When coding_session_events is read
    Then the model call carries the stamped set

  @integration
  Scenario: A dashboard groups a session's cost by an attribute
    Given model calls of one session in turns declared for different Kanban conversations and Laze channels
    When a widget groups CostUsd by Attributes['kanban.conversation'] and Attributes['laze.channel']
    Then each conversation and channel gets the cost of its own turns
