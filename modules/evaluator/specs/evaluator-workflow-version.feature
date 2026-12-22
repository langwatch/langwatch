Feature: A workflow evaluator follows the latest published workflow version unless pinned
  A workflow evaluator follows its workflow: publishing a new version changes what every
  online evaluation and guardrail using it runs. Autosaved drafts never do; only Publish.
  A person who wants an evaluator to stay put pins it to a version in the evaluator editor,
  and only a pinned evaluator says when a newer version is published (ADR-269).

  Background:
    Given a project with a workflow whose version 1 reads the input "question"
    And version 1 is published

  @unit
  Scenario: Creating a workflow evaluator records no workflow version
    When a workflow evaluator is created on the workflow
    Then the evaluator records no workflow version and follows the published one

  @unit
  Scenario: Publishing a new workflow version moves an evaluator that follows the latest
    Given a workflow evaluator created on the workflow
    When workflow version 2, which reads "question" and "context", is published
    Then a run of the evaluator uses workflow version 2
    And the evaluator asks for "question" and "context"

  @unit
  Scenario: A saved draft does not move an evaluator that follows the latest
    Given a workflow evaluator created on the workflow
    When a draft that reads "question" and "context" is saved without publishing
    Then a run of the evaluator uses the published workflow version 1
    And the evaluator asks for "question" only

  @unit
  Scenario: A workflow that no evaluator wraps runs its published version
    When the workflow runs as an evaluator with no evaluator wrapping it
    Then it runs the published version

  @unit
  Scenario: Staying on a version pins the evaluator
    Given a workflow evaluator that follows the latest workflow version
    When the person ticks "Stay on version 1"
    Then a new evaluator version records workflow version 1 with the message "Stays on workflow version 1"
    And after workflow version 2 is published, a run of the evaluator uses workflow version 1

  @unit
  Scenario: Unticking stay on version unpins the evaluator
    Given a workflow evaluator pinned to workflow version 1
    And workflow version 2 is published
    When the person unticks "Stay on version 1"
    Then a new evaluator version records no workflow version with the message "Follows the latest workflow version"
    And a run of the evaluator uses workflow version 2

  @unit
  Scenario: Unpinning an evaluator that already follows the latest writes nothing
    Given a workflow evaluator that follows the latest workflow version
    When the evaluator is unpinned
    Then no evaluator version is appended

  @unit
  Scenario: Unpinning an evaluator that runs no workflow is refused
    Given a built-in evaluator
    When the evaluator is unpinned
    Then the change is refused with "evaluator_invalid_type"

  @unit
  Scenario: A pin change never writes back a workflow the evaluator left meanwhile
    Given a workflow evaluator read on workflow A
    And the evaluator moves to workflow B before the pin change writes
    When the person pins or unpins it
    Then the change is refused as the evaluator now uses another workflow
    And the evaluator stays on workflow B

  @unit
  Scenario: Updating a pinned evaluator to the published workflow version keeps it pinned
    Given a workflow evaluator pinned to workflow version 1
    And workflow version 2 is published
    When the person clicks "Use version 2"
    Then a new evaluator version records workflow version 2 with the message "Stays on workflow version 2"
    And a run of the evaluator uses workflow version 2

  @unit
  Scenario: Updating to a version the workflow no longer publishes is refused
    Given a workflow evaluator pinned to workflow version 1
    And the editor offered "Use version 2"
    And workflow version 3 was published after that
    When the person clicks "Use version 2"
    Then the update is refused with "evaluator_workflow_version_not_published"
    And the evaluator still records workflow version 1

  @unit
  Scenario: An evaluator version at a label keeps the workflow version it was pinned to
    Given a workflow evaluator whose version pinned to workflow version 1 carries the label "production"
    And the evaluator was pinned to workflow version 2 since
    When an online evaluation pinned to "production" runs
    Then the workflow runs at version 1

  @unit
  Scenario: A run at an evaluator version that ran another workflow uses that version's pin
    Given a workflow evaluator whose version 1 ran workflow A pinned to A's version 1
    And the evaluator was moved to workflow B
    When workflow A runs as that evaluator at version 1
    Then the workflow runs at A's version 1
    And a run of workflow B at evaluator version 1 runs B's published version

  @unit
  Scenario: A run that names its evaluator reads that evaluator's pin, not another's
    Given a workflow evaluator whose version 1 ran workflow A pinned to A's version 1
    And the evaluator was moved to workflow B
    And a second evaluator on workflow A is pinned to A's version 2 at its version 2
    When workflow A runs for the first evaluator at version 1
    Then the workflow runs at A's version 1

  @unit
  Scenario: A run that names an evaluator archived since never reads another evaluator's pin
    Given a workflow evaluator on workflow A that was archived after its run was prepared
    And a second evaluator on workflow A is pinned to A's version 2
    And workflow A publishes version 3
    When workflow A runs naming the archived evaluator
    Then the workflow runs at the published version, not the second evaluator's

  @unit
  Scenario: The evaluate API and guardrails name the saved evaluator they run
    Given a saved workflow evaluator called over the evaluate API or set as a guardrail
    When it runs
    Then the run names that evaluator, so its workflow runs at the version it is pinned to

  @unit
  Scenario: The evaluate API checks a workflow monitor's input against the version it runs
    Given a monitor whose workflow evaluator is pinned to workflow version 1, which asks for "context"
    And the workflow publishes a later version that asks for nothing
    When the monitor is called over the evaluate API without "context"
    Then the call is refused for the missing "context"

  @unit
  Scenario: Moving a pinned evaluator to another workflow unpins it
    Given a workflow evaluator pinned to workflow version 1
    When the evaluator is moved to another workflow
    Then the new evaluator version records no workflow version

  @unit
  Scenario: Moving an evaluator from a workflow to code clears its workflow version
    Given a workflow evaluator pinned to workflow version 1
    When the evaluator is changed to a code evaluator with no workflow
    Then the new evaluator version records no workflow version

  @unit
  Scenario: Editing a pinned evaluator keeps its pin
    Given a workflow evaluator pinned to workflow version 1
    When the person renames the evaluator
    Then the new evaluator version still records workflow version 1

  @unit
  Scenario: Updating an evaluator whose workflow publishes nothing is refused
    Given a workflow evaluator whose workflow was unpublished
    When the person pins the evaluator to the published workflow version
    Then the update is refused with "evaluator_workflow_not_published"

  @unit
  Scenario: Pinning the version the editor offered is refused once the workflow publishes nothing
    Given a workflow evaluator that follows the latest workflow version
    And the editor offered "Stay on version 1"
    And the workflow was unpublished after that
    When the person ticks "Stay on version 1"
    Then the update is refused with "evaluator_workflow_not_published"

  @unit
  Scenario: A pinned evaluator says which version it runs and which one is published
    Given a workflow evaluator pinned to workflow version 1
    And workflow version 2 is published
    When the evaluator is read with its fields
    Then it runs workflow version 1 and the workflow publishes version 2

  @unit
  Scenario: The editor offers to stay on the published workflow version
    Given a workflow evaluator that follows the latest workflow version
    When the evaluator editor opens
    Then it offers "Stay on version 1", unticked
    And it shows no newer version notice

  @unit
  Scenario: A pinned evaluator says a newer workflow version is published
    Given a workflow evaluator pinned to workflow version 1
    And workflow version 2 is published
    When the evaluator editor opens
    Then "Stay on version 1" is ticked
    And the editor says "A newer workflow version is available" and offers "Use version 2"

  @unit
  Scenario: The upgrade step lets evaluators pinned at upgrade follow the latest again
    Given workflow evaluators that an earlier upgrade step pinned, each with several versions
    When the unpin step runs
    Then each evaluator and each of its versions records no workflow version
    And no evaluator version is appended
    And a second run writes nothing

  @unit
  Scenario: The upgrade step keeps a pin someone chose in the editor
    Given a workflow evaluator someone pinned with "Use version 2", then renamed
    When the unpin step runs
    Then the evaluator and its versions since the pin still record workflow version 2
    And its versions from before the pin record no workflow version

  @unit
  Scenario: The upgrade step keeps an evaluator moved with the previous release's Use version
    Given a workflow evaluator pinned for someone, then moved to workflow version 2 with the previous release's "Use version 2"
    When the unpin step runs
    Then the evaluator still records workflow version 2

  @unit
  Scenario: The upgrade step keeps a pin set while the previous release's step filled an older one
    Given the previous release's upgrade step read workflow version 1 as published
    And a person then pinned the evaluator to workflow version 2 with "Pin version 2"
    And the step then pinned the evaluator's earlier version to workflow version 1
    When the unpin step runs
    Then the evaluator still records workflow version 2

  @unit
  Scenario: The upgrade step keeps a pin set with the previous release's Pin version
    Given a workflow evaluator that followed the published version, pinned with the previous release's "Pin version 1"
    When the unpin step runs
    Then the evaluator still records workflow version 1

  @unit
  Scenario: The upgrade step keeps a Pin version whose earlier versions the previous release's step pinned later
    Given a workflow evaluator pinned with the previous release's "Pin version 1"
    And the previous release's upgrade step then pinned its earlier versions to version 1
    When the unpin step runs
    Then the evaluator still records workflow version 1

  @unit
  Scenario: The upgrade step keeps a pin no version records
    Given a workflow evaluator whose pin was written straight to its row, with no version recording it
    When the unpin step runs
    Then the evaluator still records that workflow version

  @unit
  Scenario: The upgrade step keeps a pin whose history does not prove a Use version move
    Given a workflow evaluator pinned with the previous release's "Pin version 1"
    And workflow version 2 was published before the previous release's upgrade step pinned its earlier versions to version 2
    When the unpin step runs
    Then the evaluator still records workflow version 1

  @unit
  Scenario: The upgrade step keeps a chosen pin moved with the previous release's Use version
    Given a workflow evaluator pinned with the previous release's "Pin version 1", then moved with its "Use version 2"
    When the unpin step runs
    Then the evaluator still records workflow version 2

  @unit
  Scenario: The upgrade step keeps a pin chosen in this release and moved after a rollback
    Given a workflow evaluator pinned with "Stay on version 1", then moved after a rollback with the previous release's "Use version 2"
    When the unpin step runs
    Then the evaluator still records workflow version 2

  @unit
  Scenario: The upgrade step unpins an evaluator pinned for someone at create
    Given a workflow evaluator created while creating pinned the published version
    When the unpin step runs
    Then the evaluator records no workflow version

  @unit
  Scenario: The upgrade step unpins a pin a workflow change wrote after a chosen pin
    Given a workflow evaluator someone pinned on workflow A, then moved to workflow B by a release that pinned B's published version
    When the unpin step runs
    Then the evaluator records no workflow version
    And its version pinned on workflow A keeps that pin

  @unit
  Scenario: The upgrade step's dry run writes nothing
    Given a workflow evaluator an earlier upgrade step pinned
    When the unpin step runs as a dry run
    Then it reports the evaluator it would unpin and writes nothing

  @unit
  Scenario: The upgrade step resumes after its checkpoint
    Given two workflow evaluators an earlier upgrade step pinned
    When the unpin step resumes from a checkpoint after the first
    Then only the second evaluator is unpinned

  @unit
  Scenario: After a rollback the upgrade step keeps both releases' chosen pins
    Given the unpin step ran
    And the release was rolled back, and the previous release pinned one evaluator at create and another through "Pin version 1"
    And a person pinned a third evaluator with "Stay on version 1" before the rollback
    When the unpin step runs again
    Then the evaluator pinned at create follows the latest
    And the evaluators pinned in the editor stay pinned

  @unit
  Scenario: The upgrade step reads an evaluator again when it was edited meanwhile
    Given a workflow evaluator an earlier upgrade step pinned
    And it is edited between the step's read and its clear
    When the unpin step runs
    Then the step reads it again and clears the pins nobody chose

  @unit
  Scenario: The upgrade step fails on an evaluator that keeps changing
    Given a workflow evaluator an earlier upgrade step pinned
    And it is edited before each of the step's clears
    When the unpin step runs
    Then the step fails after three reads and the evaluator keeps its pin

  @unit
  Scenario: The upgrade step saves its checkpoint after a page with no pin
    Given a page of evaluators none of which holds a workflow pin
    When the unpin step scans it
    Then it saves a checkpoint after the page's last evaluator and reads the next page from there

  @integration
  Scenario: Scanning for pins pages past evaluators that hold none
    Given evaluators that hold no workflow pin
    When a page of them is scanned
    Then the page holds no evaluator and names the last one it scanned
    And a scan past the last evaluator names none

  @integration
  Scenario: Clearing pins never clears a pin that changed since it was read
    Given an evaluator pinned for someone at upgrade
    When the evaluator is edited between the step's read and its write
    Then the clear leaves the changed pin as it is


  @unit
  Scenario: A pinned evaluator whose workflow publishes nothing can still drop its pin
    Given a workflow evaluator pinned to workflow version 1
    And the workflow was unpublished
    When the evaluator editor opens
    Then "Stay on version 1" is ticked, so the person can untick it
    And it shows no newer version notice
