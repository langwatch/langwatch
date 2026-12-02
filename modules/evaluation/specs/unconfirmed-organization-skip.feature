# The worker half of ADR-210: monitors run unattended on ingested traces, so the door never sees
# them. An organization nobody has confirmed an address in records a named skip instead of
# spending. Ids ECW-nn are the handles spec/red.log uses.
@evaluation
Feature: Monitors skip an organization with no confirmed member
  A legacy project key ingests traces without a person behind it, and a monitor made before
  the door asked for a confirmed address still runs on them. On an installation that sends
  email, an organization with no confirmed member gets a skipped run that says why, not a bill.

  # ECW-01
  @unit
  Scenario: A monitor on an organization with no confirmed member records a named skip and spends nothing
    Given an installation that sends email
    And an organization in which nobody has confirmed their email address
    When a monitor of one of its projects is run on an ingested trace
    Then the run is recorded as skipped with the reason that nobody has confirmed an address
    And no evaluator is called

  # ECW-02
  @unit
  Scenario: A monitor on an organization with a confirmed member runs as before
    Given an installation that sends email
    And an organization in which one member has confirmed their email address
    When a monitor of one of its projects is run on an ingested trace
    Then the evaluator is called

  # ECW-03
  @unit
  Scenario: An installation that sends no email runs every monitor
    Given an installation with no email configured
    And an organization in which nobody has confirmed their email address
    When a monitor of one of its projects is run on an ingested trace
    Then the evaluator is called
