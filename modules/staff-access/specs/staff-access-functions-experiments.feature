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
  Scenario: org.experiments answers a digest of an id LangWatch did not make
    Given an experiment and a run stored under ids a caller chose
    When the agent calls "org.experiments" for that experiment
    Then both ids are answered as stable digests after "other:"
    And the experiment can be named by its digest

  @unit
  Scenario: An empty run does not lower the rows per run
    Given runs of 10, 20 and 400 rows and one that stored none
    When the experiment is answered
    Then its p95 is over the three runs that stored rows

  @integration
  Scenario: The trail names the project once the call is known to be the organization's
    Given a redeemed "org:metadata" session on ACME naming "org.experiments"
    When the agent calls "org.experiments" for ACME's project and for a project of Globex
    Then the first trail row carries its project's id and the second carries none

  @integration
  Scenario: org.experiments skips no experiment that runs while it is paged
    Given ACME's project holds three experiments and the first page was read
    When the experiment that comes last runs, and the next page is asked for
    Then the next page still answers it

  @integration
  Scenario: org.experiments counts only the experiments the project holds
    Given ACME's project holds two experiments
    When the agent calls "org.experiments" for that project
    Then the run counts asked for name those two

  @integration
  Scenario: org.experiments answers by id when counting the project passes a limit
    Given run counts of the whole project that pass their limit
    When the agent calls "org.experiments" and follows the cursor
    Then the pages come by id and each counts only its own experiments
    And an experiment whose counts pass the limit too is answered as capped, with empty sizes

  @integration
  Scenario: org.experiments refuses a last-run cursor once the project cannot be counted
    Given a first page listed by last run
    And run counts of the whole project that pass their limit before the next page
    When the agent follows the cursor
    Then it is refused 422 with "staff_function_bad_cursor"
    And called again without a cursor, the pages come by id

  @integration
  Scenario: org.experiments answers by id when the project holds more than 500 experiments
    Given ACME's project holds 501 experiments
    When the agent calls "org.experiments" for that project
    Then the page comes by id and only its experiments are counted
