Feature: The run dialog
  As a person about to start a run
  I want one dialog that asks only what it must
  So that a repeat run is one click and a special run is still possible

  Background: one dialog, four entry points.
    The run dialog is the only place a run is configured. There is no separate
    run plan editor. It opens from a scenario row, from a test suite, from Run
    all, and from New run plan.

    The first three fix the scope, so the dialog says nothing about what runs.
    New run plan is the one entry point that asks, so it alone shows the "What
    runs" block with the four scope rules.

    The order is: "Run name", then "Agent to be tested", then "What runs" when
    the entry point asks for it, then the chip row.

    The chips are, in this order, "Add parameters", "Compare agents", "Add a
    note", "Run against a prompt", "Custom simulation models", "Run multiple
    times" and "Add evaluators". A chip adds one block to the form, and each
    added block can be removed again. The chips are drawn flat, with a dashed border and no shadow.

    A test suite is only a grouping and carries no run option. The run options
    of a run belong to the run plan its name resolves onto, so the next run
    dialog of that scope opens on the newest configuration for everybody on the
    team: the target, the targets of a comparison, the parameter
    overrides, the repeat count and the simulation models. A secret value is
    never written down: a secret row is written down by its key alone, so the
    next dialog shows the row and asks for the value again.

  # --- The run name ---

  @integration
  Scenario: The run name is the first field and holds the derived name
    Given a test suite named "Refunds" with the agent "dev-agent" used before
    When the run dialog is opened
    Then the first field reads "Run name"
    And it holds "Refunds dev-agent"
    And no text under it explains what the name does

  @integration
  Scenario: A stored run plan opens on the name it is stored under
    Given a stored run plan named "Refunds prod-agent"
    When the run dialog is opened on that plan
    Then the run name reads "Refunds prod-agent"
    And the agent is not added to the name a second time

    A plan is identified by its name, and the name of a plan already ends with
    the target it runs against. A name derived again would end with the target
    twice, the run would go out under a name no plan answers to, and that
    creates a second plan and forks the one the person opened.

  @unit
  Scenario: A test suite answers to no plan name, so its run still derives one
    Given a suite of kind test suite and a run plan of kind custom
    When each is opened in the run dialog from the Results tab
    Then the run plan opens on the name it is stored under
    And the test suite opens on a name derived from its scope and its target

  @integration
  Scenario: The derived name follows the agent until the person types
    Given the run dialog open on the test suite "Refunds"
    When another agent is chosen
    Then the run name follows the new agent
    And typing a name of their own stops it following

  @integration
  Scenario: A comparison run derives both targets into the name
    Given the run dialog open on the test suite "Refunds" with "dev-agent" chosen
    When "Compare agents" is chosen and the second row defaults to "prod-agent"
    Then the run name reads "Refunds dev-agent vs prod-agent"
    And the name reads the targets in the order the run plan sorts them

  @integration
  Scenario: The name field lists the configurations this scope ran with before
    Given a test suite that ran with two different configurations before
    When the caret of the run name is chosen
    Then both configurations are listed, newest first
    And each says what it was run with

  @unit
  Scenario: Two configurations of one plan name are told apart by what differs
    Given two stored configurations that share the plan name and differ in repeat count
    When the list of previous configurations is read
    Then both are listed
    And each names the repeat count that tells it from the other

  @integration
  Scenario: The note text is never carried over
    Given a previous run of this scope that carried a note
    When its configuration is picked from the list
    Then the note field is empty
    And no note text is listed as part of the configuration

  @integration
  Scenario: A run plan that takes a note opens the note field ready
    Given a previous run of this scope that carried a note
    When its configuration is picked from the list
    Then the note block is open
    And the note field is empty
    And the note chip is no longer offered

  @integration
  Scenario: A stored run plan that took a note opens the note field ready
    Given a stored run plan whose last run carried a note
    When the run dialog is opened on that plan
    Then the note block is open
    And the note field is empty
    And "Add a note" is no longer offered

    The plan remembers that it takes a note. The words of the note belong to
    one run, and they never leave the run store.

  @integration
  Scenario: Picking a configuration refills the dialog and opens what it used
    Given a previous configuration with parameter overrides and a repeat count of 3
    When it is picked from the list
    Then the targets, the parameters and the repeat count are filled in
    And the parameter block and the repeat block are open
    And the run name stops following the agent

  @integration
  Scenario: Typing filters the list and opens it
    Given the run dialog with three previous configurations
    When part of one name is typed
    Then only the matching configurations are listed
    And a name that matches none of them leaves a plain field with no list

  @integration
  Scenario: The arrow keys move and Enter takes the highlighted entry
    Given the run name list is open with two entries
    When the down arrow is pressed twice and Enter is pressed
    Then the second entry is taken

  @integration
  Scenario: Escape closes the list and leaves the dialog open
    Given the run name list is open
    When Escape is pressed
    Then the list closes
    And the dialog is still open

  @integration
  Scenario: A scope with no history offers a plain field
    Given a test suite that never ran
    When the run dialog is opened
    Then the run name is a plain input
    And no caret is offered

  @integration
  Scenario: The run carries the name the dialog holds
    Given the run dialog with the run name "Nightly refunds"
    When the run is confirmed
    Then the run carries that name
    And it carries the scope, the targets and the repeat count with it
    And no run option is written onto the test suite

  # --- The agent section ---

  @integration
  Scenario: The dialog opens with the agent section and nothing else expanded
    Given a test suite with a target used before
    When the run dialog is opened
    Then the section reads "Agent to be tested"
    And the target used last time is selected
    And the customize chips are shown but add no fields yet

  @integration
  Scenario: The agent section offers a way to the agent setup page
    Given the run dialog is open on the agent section
    When the label line is read
    Then it offers "Configure" on the right
    And "Configure" reads as words alone, with no icon after it
    And choosing it opens the agents page in another tab
    And the run dialog stays open

  @integration
  Scenario: The agents are shown as blocks with a local tunnel mark
    Given the project has two agents, one of them with a local tunnel
    When the run dialog is opened
    Then each agent is shown as a block with its name
    And the agent with a local tunnel carries a local tunnel mark
    And no file name and no environment name are shown

  @integration
  Scenario: A project with no target shows a Setup agent box
    Given a project with no agent and no prompt to test
    When the run dialog is opened
    Then a dotted box reading "Setup agent" is shown in place of the agent list
    And choosing it opens the instructions to set an agent up

  @integration
  Scenario: The reason a refused run cannot start is readable without a mouse
    Given a project with no agent and no prompt to test
    When the run dialog is opened
    Then Run is off
    And the dialog reads "Choose an agent to run against." beside it
    And the refused Run control is described by that sentence

  @integration
  Scenario: A run with no target selected is refused
    Given the run dialog is open with no target selected
    When Run is chosen
    Then the run is refused with "suite_targets_required"
    And the dialog stays open and says a target is needed
    And no run is scheduled

  @integration
  Scenario: The only agent of a project is not chosen for a scenario with no saved agent
    Given a project with one agent and a scenario that has no saved agent
    When the run dialog is opened
    Then the agent card is not marked chosen
    And Run sends no target and the dialog says a target is needed
    And choosing the card marks it and Run sends that agent

  # --- Chips ---

  @integration
  Scenario: The chips read in one fixed order
    Given the run dialog is open with a prompt published and parameters declared
    When the customize chips are read
    Then they read "Add parameters", "Compare agents", "Add a note", "Run against a prompt", "Custom simulation models", "Run multiple times", "Max parallel runs" and "Add evaluators"

  @integration
  Scenario: The note chip adds a note field
    Given the run dialog is open
    When "Add a note" is chosen
    Then a note field is added to the form
    And the chip is no longer offered

  @integration
  Scenario: A field added by a chip can be removed again
    Given the run dialog with a note field added
    When the note field is removed
    Then the field is gone
    And "Add a note" is offered again
    And the run carries no note

  @integration
  Scenario: The parameters chip adds one input line for the values
    Given a test suite whose scenarios declare parameters
    When "Add parameters" is chosen
    Then one input line is added for the parameter values
    And the values declared on the scenarios are already filled in
    And a name written on that line is sent as the run parameter of that name

  @integration
  Scenario: The compare chip turns the run into a comparison
    Given the run dialog with one agent chosen
    When "Compare agents" is chosen
    Then the agent section becomes the "Compare agents" rows, one per target
    And the run goes against every row, each with its own parameters
    And removing the block leaves the first row as the agent to be tested

    The rows, their defaults, the four-row cap and the refusal of two equal
    targets are in comparison-mode.feature.

  @integration
  Scenario: The simulation models chip adds the user simulator and the judge
    Given the run dialog is open
    When "Custom simulation models" is chosen
    Then the user simulator and the judge can be chosen
    And the run carries both

  @integration
  Scenario: The repeat chip adds the repeat count
    Given the run dialog is open
    When "Run multiple times" is chosen
    Then a repeat count can be given
    And the run repeats each scenario and target pair that many times

  @integration
  Scenario: The max parallel runs chip limits how many scenarios run at once
    Given the run dialog is open
    When "Max parallel runs" is chosen
    Then a number field reads "Max parallel runs", set to 1, with "Leave empty to run every scenario at once. 1 runs them one at a time."
    And the run saves the plan with that limit
    And a number typed in its place is saved instead
    And removing the block saves the plan with no limit

  @integration
  Scenario: A max parallel runs that is not a whole number holds the run
    Given the run dialog with the "Max parallel runs" block open
    When 0 is typed in its place and the run is pressed
    Then the field says "Enter a whole number from 1 to 100, or leave it empty"
    And no run starts
    But an empty field runs with no limit

  @integration
  Scenario: A stored plan with a limit opens with its max parallel runs
    Given a run plan saved with at most 2 runs in flight
    When the run dialog opens on it
    Then the max parallel runs block is shown holding 2

  # --- The parameter block ---

  @integration
  Scenario: The quiet controls of the dialog are drawn flat
    Given the run dialog in rows mode with one row
    When "Add parameter", the row remove control, the row lock and the block remove control are read
    Then none of them carries a shadow
    And only the actions at the foot of the dialog are lifted

  @integration
  Scenario: The parameter block offers a secret parameters toggle
    Given the run dialog with parameter overrides added
    When the top line of the block is read
    Then a "Secret parameters" toggle sits next to the remove control
    And the toggle is off, so the block holds one input line

  @integration
  Scenario: Turning the toggle on converts the line into key and value rows
    Given the run dialog with the parameter line "model=gpt-5, locale=de"
    When "Secret parameters" is turned on
    Then the block holds one row per pair, each with a key and a value
    And the row of "model" holds the value "gpt-5"
    And no value written on the line is lost

  @integration
  Scenario: Turning the toggle off writes the rows back onto the line
    Given the run dialog in rows mode with two plain rows
    When "Secret parameters" is turned off
    Then the block holds the single input line again
    And the line reads the rows back in the order they were shown

  @integration
  Scenario: A row can be added and a row can be taken away
    Given the run dialog in rows mode with one row
    When a row is added and a key and a value are typed into it
    Then the run carries both values
    And taking a row away drops its value from the run

  @integration
  Scenario: A row marked secret is masked and holds the block in rows mode
    Given the run dialog in rows mode with a plain row and a second row
    When the second row is marked secret
    Then its value field hides what is typed
    And the "Secret parameters" toggle can no longer be turned off
    And the toggle says a secret value cannot be written on one line

  @integration
  Scenario: A declared secret parameter is a locked row of the same list
    Given a test suite whose scenarios declare a secret parameter
    When "Add parameters" is chosen
    Then the block opens in rows mode, with no separate secret section
    And the declared secret is a row with its lock on and its key fixed
    And its value starts empty, hides what is typed, and is required
    And the plain parameters are rows of the same list
    And the run waits until the declared secret holds a value

  @integration
  Scenario: The prompt chip replaces the agent area
    Given the run dialog is open with an agent selected
    When "Run against a prompt" is chosen
    Then the prompt picker replaces the agent area
    And the prompts are listed the way the prompt list shows them, folders included

  @integration
  Scenario: Removing the prompt chip brings the agent area back
    Given the run dialog with the prompt picker shown
    When the prompt chip is removed
    Then the agent area comes back
    And the agent selected before is selected again

  # --- What runs ---

  @integration
  Scenario: An entry point that fixed the scope says nothing about it
    Given the run dialog opened from a test suite
    When the body of the dialog is read
    Then no "What runs" block is shown
    And no line says how many scenarios the scope holds
    And no line says what the run runs as

  @integration
  Scenario: New run plan opens the same dialog with the scope picker
    Given the Results tab with no plan open
    When "New run plan" is chosen
    Then the run dialog opens
    And the "What runs" block offers all four scopes
    And "All scenarios" is the one chosen
    And it says how many scenarios will run

  @integration
  Scenario: A run can be scoped to chosen test suites
    Given the run dialog opened from New run plan
    When "Selected test suites" is chosen
    Then the test suites of the project read as check boxes
    And the count follows the suites that are ticked

  @integration
  Scenario: A run can be scoped to chosen labels
    Given the run dialog opened from New run plan
    When "Selected labels" is chosen
    Then every label used by a scenario reads as a chip
    And the count follows the chips that are on

  @integration
  Scenario: A run can hold a hand-picked list of scenarios
    Given the run dialog opened from New run plan
    When "Specific scenarios" is chosen
    Then the scenarios read under the name of the test suite they are filed in
    And the count follows the scenarios that are ticked

  @integration
  Scenario: A run of one scenario is named after that scenario
    Given the run dialog opened from New run plan with an agent chosen
    When one scenario is hand-picked
    Then the run name reads that scenario name and the agent
    And it never reads a count in place of the name

  @integration
  Scenario: Running a stored run plan again keeps the scope it holds
    Given a stored run plan over a hand-picked list of scenarios
    When it is opened from the Results tab and run again
    Then the run covers the list the plan holds
    And the plan is not rewritten to cover the scenarios filed under its own id

  @integration
  Scenario: The derived name follows the scope while it is being picked
    Given the run dialog opened from New run plan with an agent chosen
    When "Selected test suites" is chosen and one suite is ticked
    Then the run name reads that suite name and the agent

  # --- Starting the run ---

  @integration
  Scenario: The dialog has Cancel and Run, with no dropdown on Run
    Given the run dialog is open
    When its footer is read
    Then it holds "Cancel" and "Run"
    And it offers no Save: running is what writes the plan down
    And Run is the only solid control
    And Run names how many scenarios it starts
    And Run carries no dropdown
    And the footer holds no other count

    A test suite carries no run option of its own. What a suite remembers is
    the newest run plan of its scope, so the scenarios below are answered by
    that plan and never by the suite row.

  @unit
  Scenario: A solid button of the surface keeps the hover of its own variant
    Given the small button every Agent Testing surface is drawn with
    When a caller asks for the solid variant
    Then the outlined border, the panel background and the quiet hover are left off
    And the button keeps the hover its own variant gives it
    And the label stays readable while the pointer is over it

  @integration
  Scenario: Confirming a run remembers the target for next time
    Given a test suite with no run plan yet
    When a target is chosen and the run is confirmed
    And the run dialog for that suite is opened again
    Then that target is already selected
    And it comes from the run plan that run wrote

  @integration
  Scenario: A suite run from the Scenarios tab opens on its newest run plan
    Given a test suite whose rail row carries no run option
    And a run plan of that suite that ran against an agent
    When "Run suite" is chosen in the rail
    Then that agent is already selected

  @integration
  Scenario: A suite remembers the parameter overrides of its last run
    Given a test suite whose newest run plan carried parameter overrides
    When the run dialog for that suite is opened again
    Then the parameter block is already open
    And it holds the values that run plan used

  @integration
  Scenario: A suite remembers that it was run against a prompt
    Given a test suite whose newest run plan ran against a published prompt
    When the run dialog for that suite is opened again
    Then the dialog opens on the prompt picker
    And that prompt is already selected

  @integration
  Scenario: The run options are remembered for the whole team
    Given a run plan of a suite written by one person, with a target and parameter overrides
    When another person opens the run dialog for that suite
    Then the same target and the same overrides are already selected

  @integration
  Scenario: The note of a run is never remembered
    Given a run of a suite with the note "checking the stricter criterion"
    When the run dialog for that suite is opened again
    Then no note field is shown
    And "Add a note" is offered again

  @integration
  Scenario: A secret parameter value is never remembered
    Given a test suite whose scenarios declare a secret parameter
    And a run of that suite with the secret filled in
    When the run dialog for that suite is opened again
    Then the locked row is empty
    And the run waits until the secret holds a value again

  @integration
  Scenario: A secret row is remembered by its key alone
    Given a run of a suite with a plain row and a secret row filled in
    When the run dialog for that suite is opened again
    Then the block opens in rows mode
    And the plain row holds the key and the value of the last run
    And the secret row holds its key with an empty value the run waits for
    And no secret value was written onto the run plan

  @integration
  Scenario: The dialog closes and the person stays where they were
    Given the run dialog is open from a scenario row
    When the run is confirmed
    Then the dialog closes
    And the view behind it does not change address

  # --- Failure paths ---

  @integration
  Scenario: A note over two hundred characters stops the run
    Given the run dialog with a note field added
    When more than two hundred characters are typed into the note
    Then the note field says it is too long
    And Run does not start a run

  @integration
  Scenario: A parameter value the scenarios do not declare is refused by name
    Given the run dialog with parameter overrides added
    When a value is given for a name none of the scenarios declare
    Then the run is refused with "scenario_parameter_unknown"
    And the rejection names the unknown name and the names the run does declare
    And it says the agent the run goes against does not declare it either

  # --- Evaluators ---
  #
  # A run carries two kinds of evaluators: the ones the test suites in its
  # scope attach, which every run of those suites gets and which are edited
  # in the suite, and the plan's own, which read only the conversation and
  # the trace, since a plan may cover scenarios from several suites.

  @integration
  Scenario: The evaluators of the suites in scope read as inherited pills
    Given a test suite that attaches an evaluator
    When the run dialog is opened on that suite
    Then an Evaluators block stands open, with no chip needed to open it
    And it reads "Inherited from <suite> · edit in the suite" over the suite's evaluators
    And each evaluator reads as a muted pill
    And the block cannot be removed while a suite in scope holds it

  @integration
  Scenario: An inherited pill opens the suite editor on that evaluator
    Given the run dialog with an inherited evaluator
    When its pill is chosen
    Then the suite editor opens on that suite, at that evaluator

  @integration
  Scenario: The evaluators chip adds the plan's own evaluators
    Given the run dialog on a suite that attaches no evaluator
    When "Add evaluators" is chosen
    Then the Evaluators block opens
    And the evaluator list opens, without the evaluators that expect a golden value

  @integration
  Scenario: A picked evaluator becomes a pill on this run
    Given the evaluator list open from the run dialog
    When "PII Leak Scanner" is picked
    Then it reads as a pill under "On this run"
    And its inputs read the conversation
    And the run goes out with it as the plan's own evaluator

  @integration
  Scenario: The evaluator list hides the evaluators the suite already attaches
    Given the run dialog on a suite that attaches an evaluator
    When "Add evaluator" is pressed under "On this run"
    Then the evaluator list opens without that evaluator

  @integration
  Scenario: The plan's own evaluator is edited in the evaluator editor with the run sources
    Given the run dialog with an evaluator of its own
    When its pill is chosen
    Then the evaluator editor opens on it with the conversation and the trace as sources, and no scenario field
    And the Required to pass switch reads under the mappings

  @integration
  Scenario: Run opens the evaluator that still reads nothing instead of running
    Given a suite in scope whose evaluator has a required input with no mapping
    When Run is chosen
    Then no run is queued
    And the suite editor opens on that evaluator
    And Run says "Configure missing mappings for evaluator" over the pointer

  @integration
  Scenario: A run the server refuses for a missing mapping says which evaluator and offers the way to it
    Given the run dialog with an agent chosen
    When the run is refused with "suite_evaluator_mappings_missing"
    Then the refusal reads inside the dialog
    And a "Configure the evaluator" action opens the suite editor on that evaluator

  @integration
  Scenario: A stored run plan opens on the evaluators it carries
    Given a stored run plan with an evaluator of its own
    When it is opened from the Results tab
    Then the Evaluators block stands open with that evaluator as a pill

  # --- Where a queued run lands ---

  @integration
  Scenario: The dialog is gone before the run drawer opens
    Given the run dialog with an agent chosen
    When the run is queued
    Then the dialog closes first
    And only then does the caller hear that the run started
    And the run drawer stays open, because no dialog tears down over it

  @integration
  Scenario: A run of several scenarios opens the results of the run it started
    Given the run dialog open on a test suite with an agent chosen
    When the run is queued
    Then the caller hears the address segment of the plan the run joined
    And the page opens the Results tab on that plan, on that run
    And no "Run scheduled" toast is shown, because the results are on screen

  @integration
  Scenario: A run of one scenario opens in the run drawer
    Given the run dialog open on one scenario with an agent chosen
    When the run is queued
    Then the run drawer opens on that scenario's run
    And the page does not move to the Results tab

  # --- Parameters the chosen agent cannot read ---
  #
  # A run resolves its values against the scenarios of the run plus the agent
  # it goes against, so the agent decides which names are known. A remembered
  # value that came with another agent is dropped; a value somebody typed is
  # never taken away, and holds the run instead.

  @integration
  Scenario: A remembered value the chosen agent cannot read is dropped
    Given a suite that remembers the parameters of a run against a connected agent
    When the dialog opens on an agent that declares none of them
    Then the parameter line holds none of the remembered names
    And the parameter block is folded away
    And Run can start

  @integration
  Scenario: A typed value nothing in the run declares is read back
    Given the run dialog with parameter overrides added
    When a value is typed for a name neither the scenarios nor the agent declare
    Then the field says the name is declared by nothing in the run, and names the agent
    And the value stays as it was typed, so the run still carries it

  @integration
  Scenario: A value the chosen agent declares is kept
    Given a suite that remembers the parameters of a run against a connected agent
    When the dialog opens on that same agent
    Then the parameter line still holds them

  @integration
  Scenario Outline: Picking an agent fills in the defaults it declares
    Given the run dialog with parameter overrides added for a scenario that declares city with default Amsterdam
    When the <kind> agent that declares world with default calm is picked
    Then the parameter line holds city=Amsterdam and world=calm
    And world is suggested as declared by that agent
    And the run carries city=Amsterdam and world=calm

    Examples:
      | kind      |
      | http      |
      | code      |
      | workflow  |
      | connector |

  @integration
  Scenario: Switching agents swaps the defaults the dialog filled in
    Given the run dialog with parameter overrides added on an agent that declares world with default calm
    When another agent that declares tone with default formal is picked
    Then the parameter line holds tone=formal and no longer holds world

  @integration
  Scenario: A saved run keeps its own values after the defaults were filled in
    Given the run dialog with parameter overrides added on an agent that declares world with default calm
    When a saved run against another agent that declares world with default stormy, holding world=calm, is picked
    Then the parameter line holds world=calm as the saved run had it

  @integration
  Scenario: A saved line leaves a default the scenarios disagree on to the run
    Given a suite of two scenarios that declare city with defaults Amsterdam and Berlin
    And it remembers a run against an agent that declares world, holding world=stormy
    When the dialog opens on that run
    Then the parameter line holds world=stormy and no city
    And each scenario takes its own city default when the run starts

  @integration
  Scenario: Switching agents never changes a typed line
    Given the run dialog with parameter overrides added on an agent that declares world with default calm
    And world=stormy has been typed on the line
    When another agent that declares tone with default formal is picked
    Then the parameter line still holds world=stormy as typed

  @integration
  Scenario: A run refused because every scenario is archived says so in the dialog
    Given a test suite in which every scenario is archived
    When the run is confirmed
    Then the dialog shows that there is nothing left to run
    And it does not show a generic unknown error

  @integration
  Scenario: A run with no name cannot start
    Given the run dialog with the run name cleared
    When the footer is read
    Then Run is off
    And it says the run needs a name
