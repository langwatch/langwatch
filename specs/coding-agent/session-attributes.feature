Feature: Custom session attributes on coding agent cost
  One long-lived coding agent session can talk in many places at once: several
  Kanban conversations, Laze channels, threads and direct messages. The person
  paying for it wants to see which of those places spent the tokens.

  A tool that hands the session a message declares custom attributes for the
  turns that follow, such as kanban.conversation or laze.channel. The declaration
  rides the langwatch.session_context record as langwatch.session.attributes, a
  JSON object string. LangWatch stamps the set in effect on every fact row of
  coding_agent_session_events, and the coding_session_events LangWatchQL view
  exposes it as the Attributes map, so a dashboard widget can group cost by it.

  Background:
    Given a coding agent session reporting telemetry to LangWatch

  @unit
  Scenario: A model call carries the attributes of the turn it belongs to
    Given the session declared kanban.conversation "swift-otter"
    When a model call of that turn is contributed
    Then its row carries kanban.conversation "swift-otter"

  @unit
  Scenario: A call exported late still lands on its own turn
    Given the session declared kanban.conversation "swift-otter" and ten seconds later laze.channel "general"
    When a model call from between the two arrives after the second declaration
    Then its row carries kanban.conversation "swift-otter", the set in effect at its own time

  @unit @integration
  Scenario: A turn's first rows carry the set its prompt hook declared
    Given the prompt hook declares kanban.conversation "quiet-heron" a moment after the prompt was submitted
    When the prompt's own row and a model call made before the declaration are contributed
    Then both rows carry kanban.conversation "quiet-heron", from the prompt on
    And a declaration never reaches back to a prompt an earlier declaration already followed

  @unit
  Scenario: A set declared outside the prompt hook starts when it was declared
    Given a set declared with langwatch ingest attributes a moment after a prompt
    When a model call from between the prompt and the declaration is contributed
    Then its row carries the set in effect before the declaration

  @unit
  Scenario: A cleared set leaves the rows that follow without attributes
    Given the session declared a set and then an empty one
    When a model call after the empty declaration is contributed
    Then its row carries no attributes

  @unit
  Scenario: The server repeats the CLI's rules
    Given a declaration with a reserved key, a key with no namespace and a value shaped like a token
    When it is contributed
    Then only the well formed, non-secret keys are kept

  @integration
  Scenario: Declarations are kept in Redis by time
    Given declarations that arrive out of order
    When the set in effect at a time is read
    Then the newest declaration at or before that time answers, and only the newest twenty are kept

  @integration
  Scenario: With Redis out of reach a declaration is retried and a row goes on unstamped
    Given the memo's Redis cannot be reached
    When a declaration, a prompt, a model call and a model call span are contributed
    Then the declaration fails so it is retried, and the other rows are contributed without attributes

  @integration
  Scenario: A dashboard groups a session's cost by an attribute
    Given model calls of one session stamped with different Kanban conversations and Laze channels
    When a widget groups CostUsd by Attributes['kanban.conversation'] and Attributes['laze.channel']
    Then each conversation and channel gets the cost of its own turns
