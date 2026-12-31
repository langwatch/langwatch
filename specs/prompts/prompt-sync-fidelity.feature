Feature: Prompt sync fidelity between the platform and local YAML
  As a developer versioning prompts with the LangWatch Prompts CLI
  I want a prompt to survive a full push/pull round-trip without losing or
  gaining fields
  So that what I edit on the platform is exactly what I get back locally,
  and what I get back locally still runs against the model provider

  Background:
    Given a project with the Prompts CLI configured

  # --- Structured outputs survive a pull (the headline bug) ---

  @unit
  Scenario: Pulling a prompt with a JSON-schema output reconstructs response_format
    Given a remote prompt whose outputs contain a json_schema entry "picnic_category"
    When the prompt is materialized to local YAML
    Then the YAML contains a response_format block with name "picnic_category"
    And the response_format schema equals the json_schema of that output

  @unit
  Scenario: Pulling a prompt with flat structured-output fields synthesizes a single-level JSON schema
    Given a remote prompt whose outputs are flat fields "l1", "l2", "l3", "reasoning"
    When the prompt is materialized to local YAML
    Then the YAML response_format schema is an object with properties "l1", "l2", "l3", "reasoning"
    And every flat field is listed as required
    And the schema sets additionalProperties to false

  @unit
  Scenario: Pulling a plain text prompt does not invent a response_format
    Given a remote prompt whose only output is the default "output" string field
    When the prompt is materialized to local YAML
    Then the YAML contains no response_format block

  @unit
  Scenario: A response_format pushed up comes back identical on pull
    Given a local prompt with a response_format named "picnic_category"
    When the prompt is pushed and then materialized back from the API shape
    Then the materialized response_format equals the one that was pushed

  @unit
  Scenario: An object-schema response_format round-trips back to flat platform fields
    Given a local prompt whose response_format schema is an object with properties "l1", "l2", "l3", "reasoning"
    When the prompt is pushed
    Then the sync payload outputs are flat fields "l1", "l2", "l3", "reasoning"
    And no single json_schema catch-all output is sent

  # --- Sync is a pure pass-through: never fabricate, never strip ---
  # If the user set a value, keep it. If they didn't, don't invent one. The
  # platform UI is the right place to stop materializing a value the user
  # never chose; the sync layer faithfully propagates whatever was stored.

  # --- The lock file only names a version whose text the local file has ---
  # The server answers "up_to_date" for an unedited file even when it holds a
  # newer version. Locking that version while the file keeps the old text would
  # make the next push save the old text over the newer version.

  @unit
  Scenario: Pushing a file that equals the server's version changes nothing
    Given a local prompt file on the server's latest version with the same text
    When the prompt is pushed
    Then the file and its version in the lock file stay as they are

  @unit
  Scenario: Pushing a file whose text equals a newer server version only moves the lock
    Given a local prompt file on version 2
    And version 4 on the platform has the same text again
    When the prompt is pushed
    Then the file is not rewritten, so its comments stay
    And the lock file names version 4
    And the prompt is reported as unchanged

  @unit
  Scenario: Pushing a file without a lock entry leaves a file with the server's text alone
    Given a local prompt file with the text of the server's latest version
    And the lock file has no entry for it
    When the server answers that the file is up to date
    Then the file is not rewritten
    And the lock file names the server's version

  @unit
  Scenario: Pushing an unchanged file that is behind the server brings the newer text into the file
    Given a local prompt file on version 2, not edited since
    And a teammate saved version 3 on the platform
    When the prompt is pushed
    Then the file holds the text, model parameters, structured output and runtime parameters of version 3
    And the lock file names version 3
    And the prompt is reported as pulled

  @unit
  Scenario: The push after that does not bring the old text back
    Given a push brought version 3 into the local file
    When the prompt is pushed again
    Then the sync payload has the text of version 3

  @unit
  Scenario: A newer version a local file cannot hold is not pulled or locked
    Given a local prompt file on version 2, not edited since
    And version 3 on the platform has a part the file format has no place for, such as an image input or a JSON Schema output the file would send back as text fields
    When the prompt is pushed
    Then the file and its version in the lock file stay as they are
    And the person is told which parts of version 3 a local file cannot hold

  @unit
  Scenario: An edit saved while the push is running is kept
    Given a local prompt file that is behind the server
    When the person saves an edit before the server answers the push
    Then the edited file and its version in the lock file stay as they are
    And the push reports an error for that prompt

  @unit
  Scenario: A failed write keeps the old prompt file
    Given a push is replacing a local prompt file with a newer version
    When the new text cannot be written in full
    Then the old file stays as it is and no unfinished file is left behind

  @unit
  Scenario: A version the CLI could not load again is not written
    Given version 3 on the platform has a message without text
    When the prompt is pushed
    Then the file and its version in the lock file stay as they are
    And the push reports an error for that prompt

  @unit
  Scenario: A newer version whose variables all are text is pulled
    Given a local prompt file on version 2, not edited since
    And the inputs of version 3 are the text variables its messages name
    When the prompt is pushed
    Then the file holds version 3 and the lock file names it

  @unit
  Scenario: Taking the server's version warns about the parts a local file cannot hold
    Given version 3 on the platform has an image input
    When the prompt is pushed with the remote version forced
    Then the lock file names version 3
    And the person is told that the next push removes the image input on the platform

  @unit
  Scenario: Taking the server's version in a conflict keeps its structured output
    Given a local prompt file on version 2 with edits
    And version 3 on the platform has structured outputs
    When the prompt is pushed and the conflict is resolved with the remote version
    Then the file has the response_format of version 3
    And the lock file names version 3

  @unit
  Scenario: Taking the local version in a conflict saves its structured output
    Given a local prompt file on version 2 with an edited response_format
    And a teammate saved version 3 on the platform
    When the prompt is pushed and the conflict is resolved with the local version
    Then the new version on the platform has the outputs of that response_format

  @unit
  Scenario: Taking the local version keeps a JSON Schema output nobody edited
    Given version 3 on the platform has a JSON Schema output with simple fields
    And the local file has the same schema in its response_format
    When the prompt is pushed and the conflict is resolved with the local version
    Then the new version on the platform still has the JSON Schema output
    And the person is told that the next push turns it into text fields

  @unit
  Scenario: Taking a local version without structured output removes it on the server
    Given a local prompt file on version 2 without a response_format
    And version 3 on the platform has structured outputs
    When the prompt is pushed and the conflict is resolved with the local version
    Then the new version on the platform has the plain text output

  @unit
  Scenario: Aborting a conflict leaves the file and the locked version alone
    Given a local prompt file on version 2 with edits
    And a teammate saved version 3 on the platform
    When the prompt is pushed and the person aborts
    Then the file and its version in the lock file stay as they are

  # --- A pulled file spells its sampling parameters the way the SDKs read them ---

  @unit
  Scenario: A pulled prompt keeps its token limit when it is read back
    Given a remote prompt with a limit of 200 tokens
    When the prompt is pulled and the file is read
    Then the prompt has a limit of 200 tokens

  @unit
  Scenario: The TypeScript SDK reads the token limit of a file pulled by an older CLI
    Given a prompt file with "maxTokens" under modelParameters
    When the TypeScript SDK reads the file
    Then the prompt has that token limit

  @unit
  Scenario: The Python SDK reads the sampling parameters of a local prompt file
    Given a prompt file with a temperature and a token limit under modelParameters
    When the Python SDK reads the file
    Then the prompt has that temperature and that token limit

  # --- New prompts start modern ---

  @unit
  Scenario: The default prompt model is a current model the registry still serves
    When I read the platform default prompt model
    Then it resolves to a model present in the model registry
    And that model is not a legacy gpt-4 generation model

  @unit
  Scenario: Pushing a prompt with no temperature sends no temperature
    Given a local prompt YAML with no modelParameters temperature
    When the prompt is pushed to the platform
    Then the sync payload has no temperature
    # The full create-push-pull cycle is asserted by the @e2e scenario below,
    # which proves removing temperature from the YAML clears it end-to-end.

  @unit
  Scenario: Creating a prompt via the CLI does not inject a temperature
    When I run "langwatch prompt create my-prompt"
    Then the generated YAML has no modelParameters temperature
    And the generated model is not a legacy gpt-4 generation model

  # --- End-to-end: a new structured-output prompt survives the full cycle ---
  # The live-agent guarantee is additionally dogfooded by the prompts skill
  # scenario test (skills/_tests/prompts-cli.scenario.test.ts).

  @e2e
  Scenario: A new structured-output prompt survives a full create, push and pull cycle
    Given a prompt created from the CLI default template
    And a response_format declaring strict JSON output
    When the prompt is pushed to the platform and pulled back
    Then the pulled prompt is still on a current model
    And the pulled prompt has no temperature the model would reject
    And the pulled response_format equals the one that was pushed
