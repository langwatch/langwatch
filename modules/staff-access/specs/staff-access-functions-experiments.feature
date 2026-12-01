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
    And the bytes of the stored targets, of a run's results and of the biggest cell
    And the latest run time, whether a run is still going and whether a read was capped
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

  @integration
  Scenario: org.experiments lists experiments by their last run
    Given ACME's project holds experiments last run on different days and one never run
    When the agent calls "org.experiments" for that project
    Then the latest run comes first and the one never run comes last

  @integration
  Scenario: org.experiments answers ten experiments unless asked for more
    Given ACME's project holds twelve experiments
    When the agent calls "org.experiments" without a limit
    Then ten are answered with the total of twelve and a cursor for the rest

  @integration
  Scenario: org.experiments answers a row per run of one experiment
    Given an experiment of ACME's project with two runs
    When the agent names it by its id, and then by its slug
    Then each run's times, rows, targets, evaluators, results and bytes are answered, newest first
    And the slug is in no answer

  @integration
  Scenario: org.experiments refuses an experiment the project does not hold
    When the agent names an experiment id or a slug the project does not hold
    Then it is refused 404 with "staff_function_not_found"

  @integration
  Scenario: org.experiments answers a hash of an id LangWatch did not make
    Given an experiment and a run stored under ids a caller chose
    When the agent calls "org.experiments" for that experiment
    Then both ids are answered as stable hashes
    And the experiment can be named by its hash

  @unit
  Scenario: An empty run does not lower the rows per run
    Given runs of 10, 20 and 400 rows and one that stored none
    When the experiment is answered
    Then its p95 is over the three runs that stored rows

  @integration
  Scenario: The trail names the project a call's input names
    Given a redeemed "org:metadata" session on ACME naming "org.experiments"
    When the agent calls "org.experiments" for ACME's project
    Then the trail row carries that project's id
