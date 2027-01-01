Feature: Evaluator versions and deploy labels
  As a LangWatch user
  I want every change to an evaluator kept as a numbered version, and labels like
  production and staging pointing at the version each caller runs
  So that monitors and the evaluation API keep running a known version while I edit

  The evaluator row stays the latest version, so every reader that names no label or
  version keeps reading what it read before. Labels follow the prompt tag rules.

  # --- Versions ---

  @unit
  Scenario: Creating an evaluator records version 1
    When a user creates an evaluator "Toxicity"
    Then the evaluator has version 1 authored by that user
    And the evaluator records that user as its creator and last updater

  @unit
  Scenario: Every update appends a version and keeps the head as latest
    Given an evaluator "Toxicity" at version 1
    When a user changes its settings with the commit message "Raise the threshold"
    Then the evaluator has versions 1 and 2, newest first
    And version 2 carries the new settings, the commit message and the user as author
    And reading the evaluator with no label or version returns the version 2 settings

  @integration
  Scenario: Concurrent updates write one version each without a conflict error
    Given two evaluators at version 1
    When several updates change the first evaluator at once while the second is updated at the same time
    Then every update succeeds
    And the first evaluator has one version per update, numbered without gaps
    And the second evaluator's update writes its version 2

  @integration
  Scenario: An update answers the number of the version it wrote
    Given an evaluator at version 1
    When two updates change its settings one after the other
    Then the first update answers version 2 and the second version 3
    And an update that changes nothing answers no version

  @unit
  Scenario: An update that changes nothing writes no version
    Given an evaluator "Toxicity" at version 1
    When an update sends the same name and settings
    Then the evaluator still has only version 1

  # --- Labels ---

  @unit
  Scenario: Deploying a label points it at a version
    Given an evaluator with versions 1, 2 and 3
    When a user with "evaluators:deploy" assigns "production" to version 2
    Then reading the evaluator with label "production" returns the version 2 settings
    And the versions list shows "production" on version 2

  @unit
  Scenario: Label names follow the prompt tag rules
    When a user assigns the label "latest" to a version
    Then it is refused with code "evaluator_label_invalid"

  @unit
  Scenario: Asking for a label that points nowhere is refused
    When a caller reads an evaluator with the label "staging" that is not assigned
    Then it is refused with code "evaluator_version_not_found"

  @unit
  Scenario: The slug shorthand picks a label or a version
    Given an evaluator "toxicity" whose "production" label points at version 2
    When the evaluation API resolves "toxicity:production" for execution
    Then the version 2 settings are used
    When it resolves "toxicity:1"
    Then the version 1 settings are used
    When it resolves "toxicity"
    Then the latest settings are used
    When a caller reads "toxicity" with the label "latest"
    Then the latest settings are used

  # --- The price of PII detection ---

  @unit
  Scenario: A new version starts PII detection only once an admin accepted the price
    Given an evaluator on an LLM judge that an online evaluation that is on or a gateway guardrail runs
    And an organization where no admin has accepted the price of PII checks
    When its new version detects PII, from the app, the API, an older version that is restored or a copy that is brought up to date
    Then it is refused with "pii_checks_price_admin_only" and no version is written
    And the same holds when what runs the evaluator cannot be read

  @unit
  Scenario: A label moves to PII detection only once an admin accepted the price
    Given an evaluator whose "production" points at an LLM judge and whose latest version detects PII
    And an online evaluation that is on or a gateway guardrail at "production"
    When "production" is moved to the latest version, or taken off
    Then until an admin accepted the price it is refused with "pii_checks_price_admin_only"
    And the label stays where it was

  @unit
  Scenario: A version or a label that starts no PII check asks for no price
    Given an organization where no admin has accepted the price of PII checks
    When the change reaches only checks that are off, checks at another label or checks that detect PII already
    Then the version is written or the label moved
    And the same holds once the price is accepted, where the checks are free, without the plan and for the upgrade's own writes

  # --- Protection ---

  @unit
  Scenario: An unattributed credential cannot bypass the deploy check
    Given a request whose only actor is an internal proof actor, such as an ownerless project key
    When its caller is resolved for a version write or a delete
    Then it is unattributed and holds no deploy permission
    And a named system actor still runs without the check

  @integration
  Scenario: Moving a label needs the deploy permission
    Given a user whose custom role holds "evaluations:manage" but not "evaluators:deploy"
    When they assign "production" through the tRPC procedure or the REST route
    Then the request is refused before the handler runs with code "permission_denied"

  @unit
  Scenario: Deleting a labelled evaluator needs the deploy permission
    Given an evaluator whose "production" label points at version 1
    And a caller without "evaluators:deploy"
    When the caller deletes the evaluator
    Then it is refused with code "evaluator_deployed_label_protected" naming the label
    And the evaluator is not archived

  @unit
  Scenario: Deleting a labelled evaluator with no caller is refused
    Given an evaluator whose "production" label points at version 1
    When a delete names no caller
    Then it is refused with code "evaluator_deployed_label_protected"
    And a named system caller still deletes it

  @unit
  Scenario: Archiving a workflow leaves its deployed evaluator live
    Given a workflow backs an evaluator with a "production" label
    When workflow records the workflow's archive
    Then the evaluator stays live and no deletion is recorded for it
    And an evaluator no label points at is archived and recorded as deleted in the same case

  @unit
  Scenario: A caller with the deploy permission deletes a labelled evaluator
    Given an evaluator whose "production" label points at version 1
    And a caller holding "evaluators:deploy"
    When the caller deletes the evaluator
    Then the evaluator is archived

  # --- Readers ---

  @integration
  Scenario: REST reads an evaluator by label or version
    Given an evaluator whose "production" label points at version 1 and whose latest is version 2
    When a client calls GET /api/v1/evaluators/:idOrSlug?label=production
    Then the response carries the version 1 settings and "version": 1
    When a client calls GET /api/v1/evaluators/:idOrSlug:2
    Then the response carries the version 2 settings

  @unit
  Scenario: The TypeScript SDK reads an evaluator at a label and moves its labels
    Given the SDK's evaluators service
    When it gets an evaluator with { label: "production" } or { version: 2 }
    Then it calls GET /api/v1/evaluators/idOrSlug with that label or version in the query
    And listVersions, assignLabel and removeLabel call the versions and labels routes

  @unit
  Scenario: The Python SDK reads an evaluator at a label and moves its labels
    Given the Python SDK's evaluators client
    When it gets an evaluator with label="production" or version=2
    Then the request carries that label or version as a query parameter
    And list_versions, assign_label and remove_label call the versions and labels routes

  @unit
  Scenario: The CLI lists an evaluator's versions and deploys a label
    When a user runs "langwatch evaluator versions <idOrSlug>"
    Then the versions are printed newest first with their labels
    When a user runs "langwatch evaluator deploy <idOrSlug> production --version 2"
    Then production points at version 2
    And without --version the label points at the latest version
    When a user runs "langwatch evaluator undeploy <idOrSlug> production"
    Then the label is removed

  # --- Restore ---

  @integration
  Scenario: Restoring a version replaces the whole evaluator
    Given a decision model judge whose version 1 has failing answers and an extra question
    And version 2 has another name, another prompt, a new setting and neither of them
    When a client calls POST /api/v1/evaluators/:evaluatorId/versions/1/restore
    Then version 3 has the name, settings, failing answers and extra question of version 1
    And the setting version 2 added is gone
    And the response says "saved": true and "restoredVersion": 1

  @integration
  Scenario: Restoring a workflow evaluator brings back its workflow and pinned version
    Given a workflow evaluator pinned to version 1 of one workflow in its version 2
    And its version 3 runs another workflow
    When version 2 is restored
    Then the evaluator runs the first workflow again, pinned to version 1

  @integration
  Scenario: Restoring the version an evaluator already is saves nothing
    Given an evaluator that already is version 1
    When version 1 is restored
    Then no version is added
    And its last editor and the time of its last edit stay as they were
    And the response says "saved": false

  @integration
  Scenario: A restore of a version the evaluator does not have is refused
    When version 9 of an evaluator with one version is restored
    Then it is refused with code "evaluator_version_not_found"

  @unit
  Scenario: A restore that would take another evaluator's workflow is refused
    Given version 1 ran a workflow that another evaluator runs now
    When version 1 is restored
    Then it is refused with code "evaluator_workflow_already_assigned"
    And no version is added
    And of two evaluators restored to one workflow at the same moment, one is refused

  @unit
  Scenario: A restore of a version whose workflow is archived is refused
    Given version 1 ran one workflow and version 2 runs another
    And the first workflow is archived
    When version 1 is restored
    Then it is refused with code "workflow_not_found"
    And no version is added and the evaluator keeps running the second workflow
    And an older version on the workflow the evaluator still runs is refused too

  @unit
  Scenario: A restore of a check that no longer runs is refused
    Given version 1 ran an evaluator type LangWatch has retired
    When version 1 is restored
    Then it is refused and the evaluator keeps its latest version

  @unit
  Scenario: The CLI saves an older evaluator version again
    Given an evaluator with three versions and "production" on version 3
    When I run "langwatch evaluator restore" with version 1
    Then the platform restores version 1 whole and I see it is saved as version 4
    And I see that the label did not move
    And a version that is not a number is refused before any request

  @unit
  Scenario: A client says when a restore saved nothing
    Given an evaluator that already is version 1
    When I restore version 1 from the CLI or over MCP
    Then I read that it is already the same and nothing was saved

  @unit
  Scenario: A client stops when the server restored another version
    Given a server that answers with another version than the one asked for
    When I restore version 1 from the CLI or over MCP
    Then the command fails and names both versions
    And a server without the restore operation is named as the reason, and nothing is saved

  @unit
  Scenario: The CLI sets the extra questions of a decision model judge
    When I run "langwatch evaluator create" or "update" with --decision-asks
    Then the platform receives them, and --decision-asks none clears them

  @unit
  Scenario: The CLI changes the program of a code evaluator
    When I run "langwatch evaluator update" with --code or --input
    Then only the program or the inputs change

  @unit
  Scenario: The CLI refuses a flag of another kind of evaluator
    When I run "langwatch evaluator update" with --code on a judge, or --settings on a code evaluator
    Then it is refused before anything is saved, and the error names the flag that fits

  @unit
  Scenario: The CLI shows an evaluator's id and extra questions
    When I create an evaluator and read it with "langwatch evaluator get"
    Then the create prints its id and the command that judges live traffic with it
    And the read prints its extra questions and reasons

  @unit
  Scenario: The CLI creates an evaluator that runs a workflow
    When I run "langwatch evaluator create" with --workflow-id
    Then it is created around that workflow
    And flags of another kind of evaluator are refused

  @unit
  Scenario: A monitor pinned to a label runs that evaluator version
    Given a monitor on an evaluator, pinned to the label "production"
    And the evaluator's latest settings differ from its production settings
    When the monitor is read for an evaluation
    Then its evaluator carries the production settings
    And a monitor with no label carries the latest settings

  @unit
  Scenario: A monitor pinned to a label that was removed keeps running latest
    Given a monitor pinned to "staging" on an evaluator with no "staging" label
    When the monitor is read for an evaluation
    Then its evaluator carries the latest settings

  @unit
  Scenario: A monitor refuses a label name the evaluator label rules refuse
    When a monitor is saved pinned to "latest", a number or a malformed name
    Then the save is refused with the label rule it breaks

  @unit
  Scenario: A guardrail pinned to a label runs that evaluator version
    Given a gateway guardrail monitor on an evaluator, pinned to the label "production"
    And the evaluator's production settings differ from the monitor's own settings
    When the gateway lists the enabled guardrail monitors
    Then the monitor carries the production engine, settings and version number
    And a guardrail monitor with no label carries the latest version's engine, settings and number
    And a guardrail monitor whose evaluator is gone carries its own settings

  @unit
  Scenario: Listing guardrail monitors reads each evaluator once
    Given several gateway guardrail monitors on the same evaluator
    When the gateway lists the enabled guardrail monitors
    Then the evaluator is read once for all of them

  @unit
  Scenario: The variables of an evaluator are those of the version at the label
    Given a code evaluator whose "production" version reads "question" and whose latest also reads "answer"
    When the evaluator at "production" is read with its variables
    Then only "question" is listed

  @unit
  Scenario: An archived evaluator runs no version
    Given an archived code evaluator whose "production" label points at version 1
    When its code is run at version 1, or it is resolved for a run at a label
    Then no code runs and the call is refused as not found
    And a monitor that still reads it keeps the stored row with no version

  # --- Backfill ---

  @unit
  Scenario: Existing evaluators get version 1 from their current settings
    Given evaluators created before versions existed
    When the background step "evaluator:backfill-versions" runs
    Then each evaluator has version 1 holding its current settings
    And its creator is read from its earliest "evaluators.create" audit entry
    And a second run writes nothing

  @integration
  Scenario: A legacy evaluator's first save keeps its old settings as version 1
    Given an evaluator created before versions existed
    When it is saved before the backfill reaches it
    Then version 1 holds the settings it had before the save
    And version 2 holds the saved settings

  # --- UI ---

  @integration
  Scenario: The evaluator drawer shows versions and opens the deploy dialog
    Given an evaluator with versions 1 and 2
    When the user opens its version history
    Then the versions are listed newest first with author, date and labels
    And "Deploy" opens a dialog with latest, production and staging rows

  @integration
  Scenario: A failed label save shows the registered error and reads the labels again
    Given the deploy dialog is open for an evaluator
    When saving a label is refused by the server
    Then the dialog stays open and shows the error's registered copy, never its code
    And the evaluator's labels are read again so a retry starts from what was saved

  @integration
  Scenario: The evaluator drawer says when its versions fail to load
    Given an evaluator whose versions cannot be read
    When the user opens its version history
    Then the drawer says the versions failed to load
    And no Deploy action is offered

  @integration
  Scenario: The deploy dialog adds a custom label and refuses a reserved one
    Given the deploy dialog is open for an evaluator with versions 1 and 2
    When the user adds a label named "latest" or a number
    Then the dialog explains why the name is refused and the label cannot be added
    And Escape closes the label input but leaves the dialog open
    When the user adds "canary", points it at version 1 and saves
    Then "canary" is assigned to version 1

  @integration
  Scenario: The online evaluation drawer picks the evaluator deploy label
    Given an online evaluation on an evaluator with "production" on version 1 and latest version 2
    When the user opens the online evaluation drawer
    Then the deploy label picker shows "latest" by default
    And picking "production" saves the online evaluation pinned to "production"

  @integration
  Scenario: The evaluators list shows who created each evaluator
    Given an evaluator created by "Ada" and one created before creators were recorded
    When the evaluators screen lists them
    Then the first shows "Created by Ada"
    And the second shows no creator
