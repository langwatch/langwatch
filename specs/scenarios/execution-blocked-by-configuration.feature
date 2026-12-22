Feature: A simulation blocked by the project's own configuration says so

  A simulation run cannot start until its models resolve: the provider has to
  be enabled, the model name has to parse, the credentials have to be there,
  and a model has to be chosen for scenarios at all. When one of those is
  missing the run fails — correctly, and with a message telling the customer
  what to change.

  What it must not do is read as an outage. Those runs were logging at error
  next to genuine platform faults, so the fleet's error stream carried a steady
  trickle of records nobody could act on, and the ones that mattered sat among
  them.

  The rule is the same one the topic-clustering classifier follows: a failure
  is the customer's only when we recognise it as theirs. An unrecognised reason
  stays ours, because telling someone their configuration is broken on the
  strength of not recognising an error is worse than logging one record too
  loudly.

  @unit @scenario-prefetch
  Scenario: A run blocked by a disabled provider is not reported as our failure
    Given a project whose scenario provider is turned off
    When the run's data is prefetched
    Then the run fails with the remediation message
    And the record is logged below error level
    And the record names the reason the run could not start

  @unit @scenario-prefetch
  Scenario: A project with no model chosen for scenarios is the customer's to fix
    Given a project with no default model configured for scenarios
    When the run's data is prefetched
    Then the record is logged below error level
    And the record names the reason the run could not start

  @unit @scenario-prefetch
  Scenario: A project with no model for the simulator gets a run refused with the remediation message, logged as a warning, not an error
    Given a project with no model for the simulator
    When the run's models are resolved
    Then the run is refused with the model-not-configured remediation message
    And the record names the reason "model_not_configured"
    And the record is logged at warn level
    And nothing is logged at error level

  @unit @scenario-prefetch
  Scenario: A project whose only models are restricted for a scenario feature gets the run refused, logged as a warning
    Given a project whose only configured models are restricted for a scenario feature
    When the run's models are resolved
    Then the run is refused with the restriction message
    And the record names the reason "model_not_configured"
    And the record is logged at warn level
    And nothing is logged at error level

  @unit @scenario-prefetch
  Scenario: A run refused for a missing model tells the customer which model to set and where
    Given a run refused because no model is set for the simulated user, the judge or the prompt being tested
    When the refusal is recorded on the run
    Then the run's error names whose model is missing in plain words
    And it points at Default models in Settings > Model Providers
    And it carries no project id, role name or feature key

  @unit @scenario-prefetch
  Scenario: A run refused for a restricted model is not told that no model is set
    Given a run refused because the only model set is restricted for scenarios
    When the refusal is recorded on the run
    Then the run's error says the model is not allowed for this simulation
    And it does not say that no model is set

  @unit @scenario-prefetch
  Scenario: A project with no default model runs on the model the resolver finds
    Given a project with no default model read for the scenario simulator and judge
    And the model-provider resolver finds a usable model for each
    When the run's models are resolved
    Then the run proceeds and is not refused
    And the simulator and the judge run on the model the resolver found

  @unit @scenario-child
  Scenario: A child the processor released is logged at info, not error
    Given a scenario child process the processor has released on purpose
    When the child closes because of the SIGTERM the release sent, or exits with a code after trapping it
    Then the close is logged at info level and not at error level

  @unit @scenario-child
  Scenario: A released child that exits cleanly is logged as released, not as a completed run
    Given a scenario child process the processor has released on purpose
    When the child exits with code 0 and no signal, because it got no job
    Then the close is logged at info as a released child
    And it is not logged as a scenario that completed successfully

  @unit @scenario-child
  Scenario: A released child that crashes with an exit code after our kill is logged at info, a known gap
    Given a scenario child process the processor has released on purpose
    And the kill the processor sent was delivered
    When the child exits with a non-zero code, because it crashed rather than trapped the signal
    Then the close is logged at info level and not at error level
    # Known gap, accepted: a numeric exit after a successful kill looks the
    # same as a trapped SIGTERM, so this crash is not reported as an error.

  @unit @scenario-child
  Scenario: A released child that something else ended is still logged at error
    Given a scenario child process the processor has released on purpose
    When the child closes from any other signal, or exits before the release could signal it
    Then the close is logged at error level

  @unit @scenario-child
  Scenario: A child nobody released that dies by itself is logged at error
    Given a scenario child process the processor has not released
    When the child closes without an exit code
    Then the close is logged at error level

  @unit @scenario-child
  Scenario: A key in a child's stderr is redacted on the line that logs its exit
    Given a scenario child process that wrote a provider key to stderr
    When the child exits, whether it failed or was released
    Then the exit line's stderr carries the text around the key but not the key

  @unit @scenario-child
  Scenario: Stopping a child closes its stdin so a child still reading its job can stop
    Given a scenario child process still reading its job from stdin
    When the processor releases it, or the timeout stops it
    Then the child's stdin is closed after the kill

  @unit @scenario-child
  Scenario: A Go child released before its job arrived exits cleanly, not at error level
    Given a Go scenario child started while the run was still being prefetched
    When the processor releases it, at start or after its SIGTERM, and its stdin closes with no bytes
    Then the child exits 0 with at most one info line
    And nothing is logged at error level

  @unit @scenario-child
  Scenario: A Go child handed a malformed job still fails at error level
    Given a Go scenario child whose stdin holds a job that is not valid JSON
    When the child reads it
    Then the child exits 1 with the parse failure as its result line
    And the failure is logged at error level

  @unit @scenario-prefetch
  Scenario: A failure we do not recognise stays ours
    Given a prefetch that fails while preparing the run
    When the run's data is prefetched
    Then the record is logged at error level

  @unit @scenario-prefetch
  Scenario: A failure carrying no reason at all stays ours
    Given a prefetch that fails without naming a reason
    When the run's data is prefetched
    Then the record is logged at error level
