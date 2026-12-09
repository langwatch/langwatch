Feature: A scenario run's own key reads restricted content on its own run's traces
  A scenario judge reads the traces of the agent under test with the run's minted key. A key
  reads restricted content as the public, so a project that restricts trace content left the
  judge blind. The run's own key now reads that content as Admins do, but only on traces its
  own spans marked at ingest, and only for runs against an http or connected agent (ADR-228).
  The mark rests on what LangWatch sets, never on what a sender writes: `scenario.run_id`,
  labels, origin and metadata stay the sender's and open nothing.

  @unit
  Scenario: A span a scenario run's own key sends carries that run's mark
    Given a scenario run whose key is bound to that run
    When the run's child sends a span over OTLP with that key
    Then the stored span carries the run's mark
    And the span's trace carries the run's mark

  @unit
  Scenario: A mark a sender writes itself is stripped at ingest
    Given a key minted for no scenario run
    When it sends a span whose span and resource attributes carry a scenario run mark
    Then the stored span carries no mark
    And a scenario.run_id the sender wrote is kept as it was written

  @unit
  Scenario: A scenario run's own key reads restricted content on its own run's trace
    Given trace content restricted to Admins
    And a run against an http agent whose key is bound to that run
    When the run's key reads a trace carrying its run's mark
    Then it sees input, output, system instructions and tool calls

  @unit
  Scenario: Another scenario run's key reads the trace as the public
    Given trace content restricted to Admins
    And a trace carrying the mark of one scenario run
    When the key of a different scenario run reads that trace
    Then all four content categories are redacted

  @unit
  Scenario: A project key reads a scenario run's trace as the public
    Given trace content restricted to Admins
    And a trace carrying the mark of a scenario run
    When a project key minted for no run reads that trace
    Then all four content categories are redacted

  @unit
  Scenario: A trace that only claims a run through what its sender writes stays redacted
    Given trace content restricted to Admins
    And a trace with no run's mark whose scenario.run_id, labels, origin and metadata name a run
    When that run's own key reads the trace
    Then all four content categories are redacted

  @unit
  Scenario: A code or workflow run's key reads its own run's trace as the public
    Given trace content restricted to Admins
    And a run against a code agent or a workflow, whose key reaches user code
    When the run's key reads a trace carrying its run's mark
    Then all four content categories are redacted

  @unit
  Scenario: A scenario run's own key reads its own run's trace as Admins do, no further
    Given trace content restricted to no one
    When a run's own key reads a trace carrying its run's mark
    Then all four content categories are redacted

  @unit
  Scenario: A run binding that cannot be read keeps the run's trace redacted
    Given trace content restricted to Admins
    And the key's run binding cannot be read
    When the run's own key reads a trace carrying its run's mark
    Then all four content categories are redacted
    And the failure is logged
