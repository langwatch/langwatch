Feature: Evaluator CLI Commands
  As a developer using LangWatch from the terminal
  I want to manage evaluators via CLI commands
  So that I can integrate evaluator management into my workflow without using the UI

  Background:
    Given I have a valid LANGWATCH_API_KEY configured

  Scenario: List evaluators
    Given my project has evaluators configured
    When I run "langwatch evaluator list"
    Then I see a table of all evaluators with name, slug, and type

  Scenario: List evaluators when none exist
    Given my project has no evaluators
    When I run "langwatch evaluator list"
    Then I see a message indicating no evaluators were found

  Scenario: Get evaluator details by slug
    Given my project has an evaluator with slug "my-evaluator"
    When I run "langwatch evaluator get my-evaluator"
    Then I see evaluator metadata and configuration

  Scenario: Get evaluator details by ID
    Given my project has an evaluator with ID "evaluator_abc123"
    When I run "langwatch evaluator get evaluator_abc123"
    Then I see evaluator metadata and configuration

  @unit
  Scenario: Get evaluator details by display name
    Given my project has an evaluator named "Tone Check" with slug "tone-check"
    When I run "langwatch evaluator get 'tone check'"
    Then I see that evaluator's metadata and configuration

  @unit
  Scenario: Get evaluator by a display name two evaluators share
    Given my project has two evaluators named "Twin" with ids "ev_1" and "ev_2"
    When I run "langwatch evaluator get Twin"
    Then I see an error listing both ids and asking me to pass the id

  @unit
  Scenario: Get evaluator by a name nothing matches
    Given my project has no evaluator with id, slug or name "ghost"
    When I run "langwatch evaluator get ghost"
    Then I see an error that the evaluator was not found
    And the error code is "evaluator_not_found"

  @unit
  Scenario: Delete an evaluator by display name is refused
    Given my project has an evaluator named "Tone Check" with slug "tone-check"
    When I run "langwatch evaluator delete 'Tone Check'"
    Then I see an error that no evaluator has that id or slug
    And the error says to find its id with "langwatch evaluator get <name>"
    And nothing is deleted

  @unit
  Scenario: Update an evaluator by display name is refused
    Given my project has an evaluator named "Tone Check" with slug "tone-check"
    When I run "langwatch evaluator update 'Tone Check' --name 'Renamed'"
    Then I see an error that no evaluator has that id or slug
    And the error says to find its id with "langwatch evaluator get <name>"
    And nothing is updated

  Scenario: Get evaluator that does not exist
    When I run "langwatch evaluator get nonexistent"
    Then I see an error that the evaluator was not found

  Scenario: Create an evaluator
    When I run "langwatch evaluator create 'My Evaluator' --type langevals/llm_boolean"
    Then a new evaluator is created and I see confirmation with its name and slug

  # Rejecting unknown types before the network, and listing the valid ones,
  # is specified in evaluator-create-validation.feature.

  @unit
  Scenario: Create an evaluator naming neither a type nor a code file
    When I run "langwatch evaluator create 'My Evaluator'" without --type or --code
    Then the command fails with a validation error asking for exactly one of --type or --code
    And no evaluator is created

  @unit
  Scenario: Create an LLM judge with its settings and the answers that fail
    When I run "langwatch evaluator create 'Rude' --type langevals/llm_category --fail-on rude,dismissive" and settings listing the categories polite, rude and dismissive
    Then the evaluator is created with those settings
    And the answers "rude" and "dismissive" count as a fail

  @unit
  Scenario: Create a judge whose failing category is called none
    When I run "langwatch evaluator create" with --fail-on none
    Then the answer "none" counts as a fail

  @unit
  Scenario: Create an evaluator that needs no model
    When I run "langwatch evaluator create 'Too long' --type langwatch/query --settings '{"resultType":"matched"}'"
    Then the evaluator is created with that type and those settings

  @unit
  Scenario: Create an evaluator with settings that are not a JSON object
    When I run "langwatch evaluator create" with --settings that is not a JSON object
    Then the command fails with a validation error naming --settings
    And no evaluator is created

  @unit
  Scenario: Create a code evaluator with settings is refused
    When I run "langwatch evaluator create" with --code and --settings
    Then the command fails with a validation error
    And no evaluator is created

  @unit
  Scenario: Change the answers that fail an evaluator
    When I run "langwatch evaluator update my-evaluator --fail-on rude"
    Then only that answer counts as a fail
    And "--fail-on none" clears them

  @unit
  Scenario: An empty list of failing answers is refused
    When I run "langwatch evaluator create" or "langwatch evaluator update" with --fail-on and no answer in it
    Then the command fails with validation_error naming the flag
    And no request is sent

  Scenario: Update an evaluator name
    Given my project has an evaluator with slug "my-evaluator"
    When I run "langwatch evaluator update my-evaluator --name 'Renamed Evaluator'"
    Then the evaluator is updated and I see confirmation

  Scenario: Update evaluator settings
    Given my project has an evaluator with slug "my-evaluator"
    When I run "langwatch evaluator update my-evaluator --settings '{"model":"gpt-4o"}'"
    Then the evaluator config is updated and I see confirmation

  Scenario: Delete an evaluator
    Given my project has an evaluator with slug "my-evaluator"
    When I run "langwatch evaluator delete my-evaluator"
    Then the evaluator is archived and I see confirmation

  Scenario: Delete an evaluator that does not exist
    When I run "langwatch evaluator delete nonexistent"
    Then I see an error that the evaluator was not found

  Scenario: Run evaluator command without API key
    Given LANGWATCH_API_KEY is not set
    When I run "langwatch evaluator list"
    Then I see an error prompting me to configure my API key

  @unit
  Scenario: Test a saved evaluator on rows with the answers I expect
    When I run "langwatch evaluator test my-evaluator --row <json> --row <json> --limit-usd 0.5"
    Then I see each row's verdict beside the answer I expect, and how many match
    And I see what the judge calls cost beside the limit

  @unit
  Scenario: Test the version named in the reference
    When I run "langwatch evaluator test my-evaluator:2 --row <json> --limit-usd 0.5"
    Then version 2 judges the row, as with --version 2
    And a label after the colon runs the version it points at

  @unit
  Scenario: Test an evaluator that is not saved on a file of rows
    When I run "langwatch evaluator test --type langevals/exact_match --settings <json> --rows-file rows.json"
    Then the rows of the file are judged with those settings
    And the request has no spending limit, as I named none

  @unit
  Scenario: A test of an evaluator that calls no model costs nothing
    Given an exact match evaluator
    When I run "langwatch evaluator test <id>" on a row without a limit
    Then the row and the total show 0.00 USD, not an unknown cost

  @unit
  Scenario: An evaluator test whose cost cannot be read says so
    Given a workflow evaluator that answers no cost
    When I test it on a row with a limit
    Then I see that the cost is unknown and that only the number of rows caps the run

  @unit
  Scenario: A paid evaluator test that failed on the server is not simply retried
    Given a paid evaluator test that failed with a server error after it was sent
    When I read the suggestions
    Then I am told that it may have run and that running it again is a new paid run

  @unit
  Scenario: A wrong flag of an evaluator test is refused before any request
    When I run "langwatch evaluator test my-evaluator" without a row
    Then the command fails and names the flag
    And nothing is requested
