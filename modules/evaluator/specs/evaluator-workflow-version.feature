Feature: A workflow evaluator runs the workflow version it was saved with
  A workflow evaluator used to run whichever version of its workflow was published
  last. A publish then changed every online evaluation using it, and a mapping
  saved for one version's inputs ran against the next version's inputs with
  fields missing. Each evaluator version now records the workflow version it
  runs. A publish never moves it: the person updates the evaluator to the
  published version, and the evaluator editor says when a newer one is there.

  Background:
    Given a project with a workflow whose version 1 reads the input "question"
    And version 1 is published

  @unit
  Scenario: Creating a workflow evaluator records the published workflow version
    When a workflow evaluator is created on the workflow
    Then the evaluator records workflow version 1

  @unit
  Scenario: Publishing a new workflow version leaves the evaluator on its version
    Given a workflow evaluator created on the workflow
    When workflow version 2, which reads "question" and "context", is published
    Then a run of the evaluator uses workflow version 1
    And the evaluator still asks for "question" only

  @unit
  Scenario: A workflow that no evaluator wraps runs its published version
    When the workflow runs as an evaluator with no evaluator wrapping it
    Then it runs the published version

  @unit
  Scenario: Updating the evaluator moves it to the published workflow version
    Given a workflow evaluator that records workflow version 1
    And workflow version 2 is published
    When the person updates the evaluator to the published workflow version
    Then a new evaluator version records workflow version 2 with the message "Runs workflow version 2"
    And a run of the evaluator uses workflow version 2

  @unit
  Scenario: Updating to a version the workflow no longer publishes is refused
    Given a workflow evaluator that records workflow version 1
    And the editor offered "Use version 2"
    And workflow version 3 was published after that
    When the person clicks "Use version 2"
    Then the update is refused with "evaluator_workflow_version_not_published"
    And the evaluator still records workflow version 1

  @unit
  Scenario: An evaluator version at a label keeps the workflow version it recorded
    Given a workflow evaluator whose version 1 records workflow version 1 and carries the label "production"
    And the evaluator was updated to workflow version 2
    When an online evaluation pinned to "production" runs
    Then the workflow runs at version 1

  @unit
  Scenario: A run at an evaluator version that ran another workflow uses that version's pin
    Given a workflow evaluator whose version 1 ran workflow A and records A's version 1
    And the evaluator was moved to workflow B
    When workflow A runs as that evaluator at version 1
    Then the workflow runs at A's version 1
    And a run of workflow B at evaluator version 1 runs B's published version

  @unit
  Scenario: A run that names its evaluator reads that evaluator's pin, not another's
    Given a workflow evaluator whose version 1 ran workflow A and records A's version 1
    And the evaluator was moved to workflow B
    And a second evaluator on workflow A records A's version 2 at its version 1
    When workflow A runs for the first evaluator at version 1
    Then the workflow runs at A's version 1

  @unit
  Scenario: A run that names an evaluator archived since never reads another evaluator's pin
    Given a workflow evaluator on workflow A that was archived after its run was prepared
    And a second evaluator on workflow A records A's version 2
    And workflow A publishes version 3
    When workflow A runs naming the archived evaluator
    Then the workflow runs at the published version, not the second evaluator's

  @unit
  Scenario: The evaluate API and guardrails name the saved evaluator they run
    Given a saved workflow evaluator called over the evaluate API or set as a guardrail
    When it runs
    Then the run names that evaluator, so its workflow runs at the version it recorded

  @unit
  Scenario: The evaluate API checks a workflow monitor's input against the version it runs
    Given a monitor whose workflow evaluator records workflow version 1, which asks for "context"
    And the workflow publishes a later version that asks for nothing
    When the monitor is called over the evaluate API without "context"
    Then the call is refused for the missing "context"

  @unit
  Scenario: Moving an evaluator from a workflow to code clears its workflow version
    Given a workflow evaluator that records workflow version 1
    When the evaluator is changed to a code evaluator with no workflow
    Then the new evaluator version records no workflow version

  @unit
  Scenario: Moving an evaluator back from code to its workflow records the published version
    Given a workflow evaluator that was changed to code and still names its workflow
    And workflow version 2 is published
    When the evaluator is changed back to a workflow evaluator
    Then the new evaluator version records workflow version 2

  @unit
  Scenario: Updating to the published version when it already runs it writes nothing
    Given a workflow evaluator that records the published workflow version
    When the person updates the evaluator to the published workflow version
    Then no evaluator version is appended

  @unit
  Scenario: Updating an evaluator whose workflow publishes nothing is refused
    Given a workflow evaluator whose workflow was unpublished
    When the person updates the evaluator to the published workflow version
    Then the update is refused with "evaluator_workflow_not_published"

  @unit
  Scenario: Pinning the version the editor offered is refused once the workflow publishes nothing
    Given a workflow evaluator that records workflow version 1
    And the editor offered "Use version 2"
    And the workflow was unpublished after that
    When the person clicks "Use version 2"
    Then the update is refused with "evaluator_workflow_not_published"

  @unit
  Scenario: The evaluator says a newer workflow version is published
    Given a workflow evaluator that records workflow version 1
    And workflow version 2 is published
    When the evaluator is read with its fields
    Then it runs workflow version 1 and the workflow publishes version 2
    And the editor says "A newer workflow version is available" and offers "Use version 2"

  @unit
  Scenario: An evaluator that records no workflow version offers to pin the published one
    Given a workflow evaluator written before workflow versions were recorded
    When the evaluator is read with its fields
    Then the editor offers "Pin version 1"

  @unit
  Scenario: An evaluator that records no workflow version asks for the published version's fields
    Given a workflow evaluator written before workflow versions were recorded
    And a draft that reads "question" and "context" was saved after version 1 was published
    When the evaluator is read with its fields
    Then it asks for "question" only, the fields of the version a run uses
    And resolving it for a run asks for "question" only

  @unit
  Scenario: Existing workflow evaluators are pinned to the published version at upgrade
    Given workflow evaluators written before workflow versions were recorded, each with several versions
    When the upgrade step runs
    Then each evaluator and each of its versions records the version its workflow publishes
    And no evaluator version is appended
    And a second run writes nothing

  @unit
  Scenario: The upgrade step pins each evaluator version to its own workflow's published version
    Given a workflow evaluator written before workflow versions were recorded
    And its older versions ran workflow A and its latest version runs workflow B
    When the upgrade step runs
    Then the older versions record the version workflow A publishes
    And the latest version records the version workflow B publishes

  @unit
  Scenario: The upgrade step pins the workflow versions of an evaluator that now runs code
    Given a workflow evaluator written before workflow versions were recorded
    And its latest version runs code and names no workflow
    When the upgrade step runs
    Then its older versions record the version their workflow publishes

  @unit
  Scenario: The upgrade step's dry run writes nothing
    Given a workflow evaluator written before workflow versions were recorded
    When the upgrade step runs as a dry run
    Then it reports the evaluator it would pin and writes nothing

  @unit
  Scenario: The upgrade step leaves an evaluator whose workflow publishes nothing to the published version
    Given a workflow evaluator written before workflow versions were recorded, on a workflow never published
    When the upgrade step runs
    Then the evaluator records no workflow version and the step counts it as unpublished
