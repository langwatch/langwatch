@cli @pii
Feature: CLI PII redaction commands
  As a developer or coding agent working from the terminal
  I want to redact personal data from text and put it back later
  So that a model or a script only sees numbered placeholders

  Background:
    Given the `langwatch` CLI is installed
    And LANGWATCH_API_KEY and LANGWATCH_ENDPOINT are set

  # --- langwatch pii redact ---

  @unit
  Scenario: redact reads the API key and endpoint the way every command does
    When I run "langwatch pii redact --text 'Alice Smith wrote'"
    Then the CLI posts to "<LANGWATCH_ENDPOINT>/api/v1/pii/redact" with that API key

  @unit
  Scenario: redact saves the mapping with its mappingId
    When I run "echo 'Alice Smith met Bob Jones' | langwatch pii redact --mapping-out mapping.json"
    Then stdout is "[NAME_1] met [NAME_2]"
    And mapping.json holds the mappingId and the mapping from placeholder to value
    And only the current user can read mapping.json

  @unit
  Scenario: redact sends the mapping and mappingId of an earlier call back
    Given mapping.json was written by an earlier "langwatch pii redact --mapping-out mapping.json"
    When I run "langwatch pii redact --text 'Alice Smith called Bob Jones' --mapping mapping.json --mapping-out mapping.json"
    Then the request carries the earlier mapping and its mappingId
    And Alice Smith keeps her placeholder
    And mapping.json keeps the same mappingId

  @unit
  Scenario: redact reads an older plain mapping file
    Given mapping.json is a plain object from placeholder to value, with no mappingId
    When I run "langwatch pii redact --text 'Alice Smith met Bob Jones' --mapping mapping.json"
    Then the request carries that mapping and no mappingId

  @unit
  Scenario: redact refuses an answer under another mappingId
    Given mapping.json holds the mappingId "pii_map_1"
    And the platform answers with the mappingId "pii_map_2"
    When I run "langwatch pii redact --text 'x' --mapping mapping.json"
    Then the command exits non-zero and prints no redacted text

  @unit
  Scenario: redact refuses an unknown level before calling the platform
    When I run "langwatch pii redact --text 'x' --level max"
    Then the command exits non-zero
    And no request is sent

  # --- langwatch pii restore ---

  @unit
  Scenario: restore runs locally and keeps JSON valid
    Given mapping.json maps "[NAME_1]" to a value with quotes
    When I run "echo '{\"to\": \"[NAME_1]\"}' | langwatch pii restore --mapping mapping.json"
    Then stdout is valid JSON with the real value
    And no request is sent

  @unit
  Scenario: restore checks the mappingId when one is given
    Given mapping.json holds the mappingId "pii_map_1"
    When I run "langwatch pii restore --mapping mapping.json --mapping-id pii_map_1 --text 'To [EMAIL_1]'"
    Then the placeholder is restored
    When I run "langwatch pii restore --mapping mapping.json --mapping-id pii_map_2 --text 'To [EMAIL_1]'"
    Then the command exits non-zero

  @unit
  Scenario: restore refuses a file that is not a mapping
    Given mapping.json holds "[1, 2]"
    When I run "langwatch pii restore --mapping mapping.json --text 'x'"
    Then the command exits non-zero
