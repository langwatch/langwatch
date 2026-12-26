Feature: The scenario judge reads its own run's trace through the worker
  As a user whose project restricts trace content
  I want the judge of a platform run to see the run's own trace as an Admin would
  So that criteria are judged on the evidence rather than on redacted placeholders,
  without any API key that can read restricted content.

  Background: the judge's trace reads travel over the child's IPC channel (ADR-229).
    A run against an http or connected agent starts a child with an IPC channel.
    Before the first agent call the child pins the run's trace id with the worker,
    which accepts it only once and only while no trace with that id exists yet.
    The judge's trace API endpoint is a placeholder origin: the child sends reads of
    it to the worker, which reads that one trace in the run's own project, never
    following a link, a parent id or a thread into another trace.

  @unit
  Scenario: The judge of an http run reads its own trace with restricted content visible
    Given a run against an http agent whose child pinned the run's trace id
    When the judge reads that trace
    Then the worker answers with the trace's spans in the run's own project
    And content restricted to Admins is visible in them

  @unit
  Scenario: Content restricted to no one stays hidden from the judge
    Given a project that restricts input to no one and output to Admins
    When the worker resolves the protections the judge reads with
    Then the input stays hidden
    And the output is visible

  @unit
  Scenario: Hidden system or tool turns hide the judge's whole conversation
    Given a project whose Admins may not see system instructions or tool calls
    And the run's conversation carries them in any format, such as a stringified Anthropic payload
    When the judge reads the run's trace
    Then every span's input, output and conversation attributes read as the redacted placeholder
    And other span attributes still reach the judge
    And other readers of the trace are unaffected

  @unit
  Scenario: The judge's read of another trace id is refused
    Given a run whose child pinned the run's trace id
    When the judge asks for a different trace id
    Then the worker refuses the read without reading any trace

  @unit
  Scenario: A second pin to another trace id is refused
    Given a run whose child pinned the run's trace id
    When the child asks to pin a different trace id
    Then the worker refuses the pin
    And reads of the first trace id are still answered

  @unit
  Scenario: A trace id that already holds spans cannot be pinned
    Given a trace id under which the project already holds spans
    When a run's child asks to pin it
    Then the worker refuses the pin
    And no read of any trace is answered for that run

  @unit
  Scenario: A span linking to another trace never pulls that trace into the judge's read
    Given the run's trace holds a span with a link and a thread id naming another trace
    When the judge reads the run's trace
    Then the worker reads only the run's trace id
    And the answer holds only the run's own spans

  @unit
  Scenario: A trace too large for one reply is refused, never truncated
    Given the run's trace holds more spans than one reply may carry
    When the judge reads the run's trace
    Then the worker counts the trace's spans before the read and answers 413 with no spans

  @unit
  Scenario: A child past its read budget is answered 429
    Given the run's child already has the most reads in flight, or has spent this window's reads
    When the judge reads the run's trace again
    Then the worker answers 429 without reading the trace

  @unit
  Scenario: A pin is refused when either a summary or stored spans exist for the id
    Given the project holds a summary, or stored spans, under the run's trace id
    When the child pins that trace id
    Then the worker refuses the pin

  @unit
  Scenario: Only the exact placeholder origin is rerouted
    Given a request to a URL that differs from the placeholder origin by port, scheme or host
    When the judge's fetch handles it
    Then it is left untouched

  @unit
  Scenario: A read the store cut short of the trace is refused
    Given the store returns fewer of the run's spans than it holds
    When the judge reads the run's trace
    Then the worker answers 413 with no spans

  @unit
  Scenario: A trace of exactly the reply cap is answered whole
    Given the run's trace holds exactly as many spans as one reply may carry
    When the judge reads the run's trace
    Then the worker answers 200 with every span

  @unit
  Scenario: A request that is not a trace read goes to the real network untouched
    Given the judge's trace relay is installed in the child
    When the child fetches any other URL
    Then the request reaches the real fetch unchanged
    And nothing is sent to the worker

  @unit
  Scenario: Only the SDK's evaluator calls on the placeholder origin reach LangWatch
    Given the judge's trace relay is installed in the child
    When the SDK lists evaluators, reads a saved evaluator or runs an evaluation
    Then the call goes to the real LangWatch endpoint
    And any other request to the placeholder origin gets a 404 and is not forwarded

  @unit
  Scenario: The SDK's settle-settings request is answered not found
    Given the judge's trace relay is installed in the child
    When the SDK asks the placeholder origin for its settle settings
    Then it gets a 404 and keeps the run's own wait settings

  @unit
  Scenario: A code target's run is unchanged
    Given a run against a code agent
    When the worker starts its child
    Then the child gets no IPC channel and no judge trace session is opened

  @unit
  Scenario: A pin that could not be sent is logged with its cause
    Given a run whose pin message cannot be sent to the worker
    When the first agent is called
    Then the log line holds the reason and the error under it
    And the agent is called all the same

  @integration
  Scenario: The child relays an http run's judge trace reads over IPC
    Given a child running an http agent's scenario
    When the run starts
    Then the judge's trace API endpoint is the placeholder origin
    And the child pins the run's trace id before the agent's first call
    And the judge's trace read is answered over IPC, never by the network

  @integration
  Scenario: A code run's child installs no relay
    Given a child running a code agent's scenario
    When the run starts
    Then no judge trace channel is opened and the global fetch is left as it was
