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
  hook's declaration starts at its turn's prompt when it was made within 30
  seconds of it, by the clock of the machine running the session; a later one
  starts at its own time.

  Background:
    Given a coding agent session reporting telemetry to LangWatch

  @unit
  Scenario: A declaration is kept as a row of its own
    Given the prompt hook declared kanban.conversation "swift-otter"
    When the declaration is contributed
    Then it becomes a prompt_attributes_declared row carrying that set
    And a session context record with no attributes becomes no row

  @unit
  Scenario: The server drops what the CLI would refuse
    Given a declaration from an older CLI or a direct OTLP sender
    And it holds a token-shaped value, a reserved namespace and a key with no namespace
    When the declaration is contributed
    Then its row keeps only the safe keys

  @integration
  Scenario: A session's event list leaves declaration rows out unless asked for
    Given a session with a model call and a declaration row
    When its events are listed with no kinds
    Then only the model call is listed
    And asking for the declaration kind lists the declaration

  @integration
  Scenario: A turn's first rows carry the set its prompt hook declared
    Given the prompt hook declares a set a moment after the prompt was submitted
    And the prompt's own row and the turn's first model call were written before the declaration
    When coding_session_events is read
    Then both rows carry the set the hook declared for their turn
    And a declaration never reaches back to a prompt an earlier declaration already followed

  @integration
  Scenario: A prompt hook's late declaration starts when it was made
    Given the prompt hook declares a set more than 30 seconds after its prompt
    When coding_session_events is read
    Then the prompt and the calls before the declaration keep the set before it
    And the calls after the declaration carry the new set

  @integration
  Scenario: A set declared outside the prompt hook starts when it was declared
    Given langwatch ingest attributes declares a set just after a prompt
    When coding_session_events is read
    Then that prompt keeps the set before it
    And the calls after the declaration carry the new set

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

  @integration @regression
  Scenario: A windowed read keeps the set declared before the window
    Given a session declared a set before a dashboard's window and made a model call inside it
    When coding_session_events is read bounded below on TimeUnixMs to the window
    Then the call inside the window carries the set declared before it
    And every row carries the set the whole-history view gives it

  @unit @integration @regression
  Scenario: A windowed read reads only the declarations of the window's sessions
    Given many sessions whose rows and declarations are all older than the window
    When coding_session_events is read bounded below on TimeUnixMs to the window
    Then the executor sends it to coding_session_events__floor from that bound
    And it reads fewer rows than the older sessions hold

  @integration @regression
  Scenario: Every row carries the set of the newest declaration that took effect at or before it
    Given sessions with prompt hook and outside declarations, re-delivered declarations and rows before any declaration
    When coding_session_events is read whole and bounded below to a window
    Then every row carries the set of the newest declaration that took effect at or before it
    And a row before every declaration keeps the set stored on it
    And no row is repeated or left out
    And the same holds when it joins coding-agent's filled declarations copy

  @integration
  Scenario: A declaration written twice governs once
    Given the prompt hook's declaration reached LangWatch twice
    When coding_session_events is read
    Then the turn's rows carry its set
    And each row is read once

  @integration @regression
  Scenario: A long session's attributes are read within the memory cap
    Given sessions of 500 to 4,000 turns, each prompt declaring a set
    When a dashboard widget reads a day of cost by Attributes under the shipped 1 GB cap
    Then every read answers and peaks under 64 MiB
    And the peak grows no faster than the session does
    And the same holds when it joins coding-agent's filled declarations copy

  @integration @regression
  Scenario: A read of one session reaches only that session's declarations
    Given a session among hundreds of others that declared sets
    When coding_session_events is read for that SessionId alone
    Then it reads fewer rows than the other sessions hold

  # coding-agent copies the prompts and declarations into the unpartitioned
  # coding_agent_session_declarations (modules/coding-agent/specs/session-declarations.feature),
  # and marks each ClickHouse server filled once its older rows are in.

  @unit
  Scenario: coding_session_events keeps reading the session events until the copy is marked filled
    Given a ClickHouse server whose declarations copy carries no filled mark
    When LangWatchQL provisions coding_session_events and its floored twin
    Then both join the declarations from coding_agent_session_events
    And the reader is granted and policed on the copy all the same

  @unit
  Scenario: A copy's mark that cannot be read keeps coding_session_events on the session events
    Given a ClickHouse server whose declarations copy mark cannot be read
    When LangWatchQL provisions coding_session_events and its floored twin
    Then both join the declarations from coding_agent_session_events, as before the copy
    And the run warns and still converges, so a later pass reads the mark again

  @unit @integration
  Scenario: coding_session_events reads the declarations copy once coding-agent marks it filled
    Given the server's declarations copy carries the filled mark
    When LangWatchQL provisions coding_session_events and its floored twin
    Then both join the declarations from the copy, read FINAL
    And the floored twin reads only the copy's sessions with a session event from its bound
    And every row carries the set it carried before the switch
    And no other view changes

  @unit
  Scenario: The next reconvergence switches coding_session_events once the copy is marked
    Given coding_session_events was provisioned before the server's copy was marked
    When the reconvergence check reads the mark
    Then it replaces coding_session_events and its twin, whichever still read the session events
    And a view reading a copy with no mark goes back to the session events

  @integration
  Scenario: Full LWQL reconciliation refreshes both existing session view definitions
    Given the existing coding_session_events view and its floored twin use the array declarations
    When the full LangWatchQL reconciliation runs
    Then both views use the interval definitions
    And reconciling again keeps both interval definitions
