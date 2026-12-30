Feature: Monitor service boundary

  @unit
  Scenario: Creating a monitor requires a project evaluator
    Given a monitor create command without an evaluator
    When the Monitor service creates it
    Then MonitorEvaluatorRequiredError is thrown

  @unit
  Scenario: Updating a legacy monitor may preserve its missing evaluator
    Given an existing legacy monitor
    When the update omits evaluatorId
    Then the monitor is updated without evaluator validation

  @unit
  Scenario: Explicitly removing an evaluator is rejected
    Given an evaluator-backed monitor
    When the update sets evaluatorId to null
    Then MonitorEvaluatorRequiredError is thrown

  @unit
  Scenario: A monitor can be created paused in one write
    Given a create command with enabled set to false, and one that leaves enabled out
    When the repository stores both
    Then the first reads back disabled and the second reads back enabled

  @integration
  Scenario: The REST API creates a monitor switched off
    When a monitor is created over REST with enabled false
    Then it is answered and stored switched off
    And one that leaves enabled out is stored switched on

  @integration
  Scenario: A check no run can use is refused by every save
    Given a check type no evaluator has, and settings the evaluator's schema refuses
    When a monitor is created or updated with either, in the editor or over REST
    Then the save is refused, naming the check type or its settings
    And nothing is written

  @unit
  Scenario: A new check type is held to the settings the monitor keeps
    Given a stored monitor with settings of its evaluator
    When a patch names another check type and no settings, and that type refuses the stored ones
    Then the patch is refused, naming the settings, and nothing is written

  @integration
  Scenario: A move that keeps settings the new evaluator cannot use says how to fix it
    Given a stored monitor whose settings do not fit another evaluator
    When an update over REST moves it to that evaluator and names no parameters
    Then it is refused with code "monitor_parameters_unused", which says to send empty parameters

  @integration
  Scenario: An older monitor whose check no run can use stays editable
    Given a stored monitor whose check type no evaluator has any more
    When an update over REST names neither its check type nor its parameters
    Then the update is saved

  @unit
  Scenario: A module caller creates a monitor under the id it gives
    Given a create command from another module that names an id
    When the Monitor service creates it
    Then the monitor is stored under that id, and a command without one gets a minted id
    And the public create routes take no id

  @unit
  Scenario: Monitor mappings are canonicalised
    Given a create or update command with empty mappings
    When the Monitor service persists it
    Then mappings contain mapping and expansions keys

  @unit
  Scenario: A REST monitor mapping is checked at the door
    Given a REST create or update body whose mappings has a mapping but no expansions
    When the door validates the body
    Then the mapping is accepted with no expansions
    And a mapping that is not an object of fields is refused as a validation error naming mappings

  @unit
  Scenario: A REST monitor mapping the evaluation runtime cannot read is refused
    Given a REST create or update body mapping "input" to { "key": "input", "source": "trace" }
    When the door validates the body
    Then it is refused as a validation error naming mappings, mapping and input
    And the message lists the trace and thread sources a mapping may use
    And an expansion the runtime does not know is refused the same way
    And no monitor is written, so no run can fail on the mapping and pause the monitor

  @unit
  Scenario: A REST monitor mapping in the runtime's shape is accepted
    Given a REST create body mapping "input" to { "source": "input" } and "conversation" to { "source": "traces", "type": "thread" }
    When the door validates the body
    Then the monitor is created with those mappings

  @unit
  Scenario: Runtime reads are project scoped
    Given monitors in two projects
    When a project reads enabled ON_MESSAGE monitors
    Then only that project's enabled ON_MESSAGE monitors are returned

  @integration
  Scenario: The project's online evaluations are listed by name in natural order
    Given online evaluations named "10. Tone", "9. Toxicity", two named "2. Faithfulness", "Relevancy" and "relevancy"
    When the project's online evaluations are listed, on Postgres and on the memory twin
    Then they come back by name ignoring case, numbers compared as numbers: "2.", "9.", "10.", then "Relevancy"
    And names equal when case is ignored come back by id, so the list keeps one order on every load

  @unit
  Scenario: The project's monitor list carries a pinned monitor's evaluator at its label
    Given a monitor pinned to a label of its evaluator
    When the project's monitors are listed
    Then that monitor carries the evaluator as saved at the label, as it runs

  @unit
  Scenario: A monitor whose evaluator holds an engine this release does not know still lists
    Given two monitors, one whose evaluator's stored engine is a kind a later release added
    When the project's monitors are listed
    Then both monitors are listed
    And that evaluator reads no engine, so its legacy evaluator type decides how it runs

  @unit
  Scenario: Monitors pinned to the same label share one version read
    Given two monitors pinned to the same label of one evaluator
    When the project's monitors are listed
    Then the evaluator's version at that label is read once for both

  @unit
  Scenario: A monitor is found by its slug inside its own project
    Given a monitor with a slug in one project
    When the slug is looked up in that project and in another
    Then the first lookup finds the monitor and the second finds none

  @integration
  Scenario: A monitor slug is unique inside its project
    Given a monitor with a slug in one project
    When another monitor is created with that slug in the same project and in another
    Then the same project refuses it and the other project accepts it

  # The slug is the address guardrail and evaluate calls use, so only the create sets it.
  @integration
  Scenario: Switching a monitor off and on keeps its slug
    Given a monitor with the slug its creation gave it
    When an update disables it and another enables it again
    Then the monitor keeps that slug

  @integration
  Scenario: Renaming a monitor keeps its slug
    Given a monitor with the slug its creation gave it
    When an update gives it another name
    Then the monitor has the new name and the slug it had before

  @integration
  Scenario: Two monitors with the same name both stay editable
    Given two monitors of one project that share a name
    When each of them is updated
    Then both updates are saved
    And each monitor keeps its own slug

  @integration
  Scenario: Publishing an experiment again keeps its monitor's slug
    Given an experiment already published as a monitor
    When the experiment is published again under another name and slug
    Then the monitor has the new name and the slug it had before

  @unit
  Scenario: Another evaluation that cannot be read does not block an experiment
    Given a project with an evaluation this release cannot read
    When an experiment is published as a monitor, and its monitors are then deleted
    Then both succeed, because only the experiment's own monitor is read

  @unit
  Scenario: Replicating a monitor creates a disabled target monitor
    Given a monitor in a source project
    And any linked evaluator has been copied to the target project
    When the Monitor service replicates the monitor with the target evaluator id
    Then the target monitor has a unique name and slug
    And the target monitor is disabled
    And the source monitor is unchanged

  @unit
  Scenario: Missing monitor reads throw
    Given no monitor exists for the project and id
    When a caller requests it
    Then MonitorNotFoundError is thrown

  @integration
  Scenario: A write naming an absent monitor is refused by name
    Given no monitor exists for the project and id
    When a caller toggles or deletes it
    Then the write is refused as monitor_not_found rather than as a server fault
    And every stored backend answers the same refusal

  @unit
  Scenario: A change made on a monitor as it stands keeps what it does not name
    Given a member changed only the query of an online evaluation they had opened
    When the change is sent with the time the evaluation was last changed when they opened it
    Then the query is written and the name, sampling and judge settings stay as they were

  @unit
  Scenario: A change made on a monitor another member changed since is refused
    Given another member saved the online evaluation after it was opened
    When the change is sent with the time the evaluation was last changed when it was opened
    Then it is refused as monitor_changed and the other member's save stays as it is
    And a save that lands between the read and the write of the change refuses it too

  @unit
  Scenario: A monitor's platform link is built on the process's public base URL
    Given a process whose deployment named a public base URL
    When the monitor app builds a monitor's platform link
    Then the link starts with that base URL, the project slug and the monitor path

  @unit
  Scenario: An evaluation moved to another evaluator says since when it runs it
    Given an online evaluation that runs one evaluator
    When a member moves it to another evaluator
    Then it holds the time of the move
    And renaming it, or saving it with the same evaluator, keeps that time
    And one without an evaluator holds the time it was turned into another check instead

  @unit
  Scenario: A system-created evaluation a member repurposes is billed
    Given an online evaluation the system created, whose results are not billed
    When a member changes its check, evaluator, query, filters, level or schedule
    Then it is no longer marked system-created, so its results are billed from that write on
    And renaming it, pausing it, enabling it or changing its daily cap keeps the mark
    And when a member edits its evaluator to run anything but topic clustering, its items carry no mark and bill
