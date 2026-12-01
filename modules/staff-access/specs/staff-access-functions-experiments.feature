Feature: Experiment ops functions
  A staff session reads how big a project's experiments are, so a slow or frozen experiments page
  can be judged without reading the customer's data. Outputs carry ids, types, counts, bytes and
  times only. The slug comes from the customer's name for an experiment, so it is withheld and the
  id is answered. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: org.experiments answers the size of each experiment in one project
    Given ACME's project holds an experiment with runs
    When the agent calls "org.experiments" for that project
    Then its row carries the id, the type, the run count and how many runs were measured
    And the p95 and highest rows per run, targets, evaluators and metadata keys
    And the biggest cell in bytes, the latest run time and whether a run is still going
    And no slug, name or cell content

  @integration
  Scenario: org.experiments answers an experiment without runs as zeros
    Given ACME's project holds an experiment nobody has run
    When the agent calls "org.experiments" for that project
    Then its row counts zero runs, names no run time and is not running

  @integration
  Scenario: org.experiments refuses a project of another organization
    Given a redeemed "org:metadata" session on ACME naming "org.experiments"
    When the agent calls "org.experiments" for a project of Globex
    Then it is refused 404 with "staff_function_not_found"
    And no experiment is read

  @integration
  Scenario: org.experiments measures only the experiments on the page asked for
    Given ACME's project holds three experiments
    When the agent calls "org.experiments" with a limit of 2 and follows the cursor
    Then each page carries its own experiments and the total of three
    And each read of run sizes names only that page's experiments

  @integration
  Scenario: org.experiments refuses a page over 50 experiments
    Given a redeemed "org:metadata" session on ACME naming "org.experiments"
    When the agent calls "org.experiments" with a limit of 51
    Then it is refused 422 with "staff_function_bad_input"
