Feature: PII detection runs only once someone switches it on with its price known
  PII detection runs on a paid model. The upgrade's move leaves it switched off, and switching it on
  needs the paid plan, or the Enterprise licence on a self-hosted server.

  # --- The move ---

  @unit
  Scenario: The move switches PII detection off
    Given a PII evaluation, a PII guardrail and a PII monitor without an evaluator row, all on
    When the move runs
    Then each of them is off and the report notes "pii_switched_off" for it
    And every other evaluation keeps its enabled state

  @unit
  Scenario: The move switches PII detection off whether or not the project may run it
    Given an organization with the paid plan, and one without it, that accepted no price
    When the move runs on each
    Then the PII evaluation is off in both

  @unit
  Scenario: The move leaves PII detection on where its price is accepted or staff keep it free
    Given an organization whose admin accepted a price that covers checks, or whose checks staff keep free
    When the move runs
    Then its PII detection stays on, with any yes given before
    And the report notes "pii_left_on" for it

  @unit
  Scenario: Terms that cannot be read leave PII detection for the next pass
    Given PII detection that is on, in an organization whose terms cannot be read
    When the move runs
    Then nothing is written on it, the report says "pii_terms_unreadable" and the organization is held as pending
    And every other evaluation moves
    And the next pass that reads the terms decides it

  @unit
  Scenario: A second move leaves PII detection someone switched on
    Given PII detection the move switched off and a member switched on again
    When the move runs again
    Then it stays on

  @unit
  Scenario: A project the move holds keeps its PII detection as it was
    Given a Cloud project with the online evaluations editor off
    When the move runs
    Then its PII evaluation stays on and the report does not note it

  @unit
  Scenario: The move leaves a workflow evaluator with an old PII check type on
    Given an evaluation that runs a workflow or code evaluator, whose check type still names PII detection
    When the move runs
    Then it stays on, because it does not run PII detection

  @unit
  Scenario: A save that read PII detection on does not undo the move's switch-off
    Given a save that read PII detection while it was on
    When the move switches it off before that save writes
    Then the save is refused as out of date and starts again from the stored evaluation
    And the evaluation stays off, also when the save says it is on
    And the save asks for no plan, because it switches nothing on

  @unit
  Scenario: The move leaves an evaluator that no longer detects personal data on
    Given an evaluation whose PII evaluator was changed to an LLM judge or to code
    When the move runs
    Then it stays on

  @unit
  Scenario: A publish that read PII detection on does not undo the move's switch-off
    Given an experiment's PII detection that is on when it is published again
    When the move switches it off before the publish is written
    Then the publish is stored and PII detection stays off

  # --- Switching it on ---

  @unit
  Scenario: A save that names PII detection as the new judge switches it on
    Given an evaluation that is on with an LLM judge
    When the editor saves it with PII detection as its check type, and the evaluator's version after it
    Then the save needs the paid plan and records that it was switched on
    And a later move leaves it on

  @unit
  Scenario: PII detection at a label counts as PII detection
    Given an evaluator whose latest version is an LLM judge and whose label points at PII detection, or the other way round
    When a member creates an evaluation on that label, moves one to it or switches one on
    Then the plan is asked for by the version the label points at

  @unit
  Scenario: PII detection cannot be switched on without the plan
    Given an organization without the paid plan or the licence
    When a member switches PII detection on, creates it, saves it on, or turns another evaluation into it
    Then the write is refused with "pii_model_plan_required" and nothing is written
    And with the plan but the price of PII checks not accepted in Data privacy, it is switched on and its checks are skipped until an admin accepts

  @unit
  Scenario: Asking what a write would switch on refuses PII detection without the plan
    Given an organization without the plan PII detection needs
    When someone asks what creating or switching on PII detection would start, before confirming it
    Then the answer is the refusal the write itself would give, and nothing is written

  @unit
  Scenario: Publishing PII detection from an experiment needs the plan when that switches it on
    Given an organization without the paid plan or the licence
    When a member publishes an experiment's PII detection as an online evaluation
    Then the write is refused with "pii_model_plan_required" and nothing is written
    And publishing again over one that is already on keeps it on

  @unit
  Scenario: PII detection is switched on when the server cannot tell whether the plan includes it
    Given a server that cannot read the plan, or a self-hosted server with no PII model set up
    When a member switches PII detection on
    Then it is on and records when, so a later move leaves it on
    And a run that finds no plan, no licence or no model checks nothing and bills nothing

  @unit
  Scenario: PII detection can be switched on with the plan
    Given an organization with the paid plan
    When a member switches PII detection on
    Then it is on

  @unit
  Scenario: Everything else about PII detection needs no plan
    Given an organization without the paid plan or the licence
    When a member switches PII detection off, creates it switched off, or renames it while it is on
    Then the write is stored

  @unit
  Scenario: Other evaluations are switched on without the plan
    Given an organization without the paid plan or the licence
    When a member switches an LLM judge on
    Then it is on

  # --- The yes to its price ---

  @unit
  Scenario: A yes to the price is saved on the evaluation it was given for
    Given an organization with the paid plan
    When a member confirms the price while switching PII detection on, creating it or saving it
    Then that evaluation or guardrail keeps when the yes was given, and no other one does

  @unit
  Scenario: A yes on PII detection that is already on counts as switching it on
    Given PII detection that is on since before its price
    When a save carries a yes to the price
    Then it also records that it was switched on, so a later move leaves it on with its yes

  @unit
  Scenario: A yes to the price on its own leaves a paused evaluation paused
    Given PII detection another member paused, or that paused itself, after a member's page read it as on
    When that member's yes to the price arrives without saying on or off
    Then the yes is kept and the evaluation stays paused, with its reason
    And one that is still on stays on and records that it was switched on

  @unit
  Scenario: PII detection switched on without a yes has none saved
    Given an organization with the paid plan
    When the API, the MCP server or the CLI switches PII detection on
    Then it is on and no yes is saved

  @unit
  Scenario: The move clears a yes to the price
    Given PII detection that is on with a yes
    When the move switches it off
    Then its yes is gone

  @unit
  Scenario: A yes on a save that leaves PII detection is not kept
    Given PII detection that is on
    When a save turns it into an LLM judge and carries a yes to the price
    Then no yes is saved

  # --- On the page ---

  @integration
  Scenario: The price is quoted in the currency the organization pays in
    Given PII detection on LangWatch Cloud, for an organization with a subscription or without one
    When a member switches it on
    Then a euro subscription reads "PII detection costs €0.425 per 1M characters it reads, excl. VAT."
    And a dollar subscription reads "PII detection costs $0.50 per 1M characters it reads."
    And a plan whose name says no currency is quoted in the one billing answers
    And without a subscription the currency is the one the plans page detects for the member
    And while the currency loads Switch on waits, and one that cannot be read offers to try again

  @integration
  Scenario: Where PII detection has no price it is switched on without a question
    Given a self-hosted server with the Enterprise licence, or an organization that has PII detection free
    When a member switches PII detection on
    Then no dialog opens, it is on, and no yes to a price is saved
    And that also holds when Save is pressed before the server says there is no price
    And nothing offers to confirm a price

  @integration
  Scenario: An organization on the free list that accepted the price is shown it
    Given an organization LangWatch pays PII detection for on LangWatch Cloud
    When Data privacy says an admin accepted the price or LangWatch never paid, or has not answered yet
    Then switching PII detection on shows its price first

  @integration
  Scenario: A self-hosted server without the licence says only what it needs
    Given a self-hosted server without the Enterprise licence
    When a member switches PII detection on
    Then the dialog says "PII detection needs an Enterprise licence." and names no price

  @integration
  Scenario: PII detection that is on without a yes offers its price again
    Given PII detection on LangWatch Cloud that is on with no yes to its price
    When a member opens the list or its page
    Then it offers to confirm the price, in the same dialog
    And confirming saves the yes and leaves it on

  @integration
  Scenario: A PII guardrail that is off says what that means
    Given a PII guardrail that is off
    When a member opens its page, or points at its status in the list
    Then it says "Off. This guardrail checks nothing and lets everything through."
    And an evaluation that is off does not say it

  @integration
  Scenario: Switching PII detection on shows its price first
    Given PII detection that is off
    When a member switches it on from the list or its page
    Then a dialog shows the price and nothing is written yet
    And confirming switches it on

  @integration
  Scenario: The dialog says why PII detection cannot be switched on
    Given PII detection that is off and an organization without the paid plan
    When a member switches it on
    Then the dialog says it needs a paid plan and offers no button to switch it on

  @integration
  Scenario: The dialog waits until the server says whether PII detection can run
    Given PII detection that is off
    When a member switches it on and the server has not answered yet, or the request failed
    Then the dialog switches nothing on until the server answers
    And a request that failed is said so, with a button to try again

  @integration
  Scenario: Saving a new PII evaluation shows its price first
    Given a new evaluation that judges with PII detection
    When the member saves it
    Then a dialog shows the price and nothing is written yet
    And confirming saves the evaluation

  @unit
  Scenario: Saving an edit asks for the price only when it switches PII detection on
    Given a saved evaluation open in the editor with PII detection as its judge
    When the member saves it
    Then the price is asked when it was on with another judge, or had paused itself
    And it is not asked when PII detection was already on, with a yes or without, or when it is off

  @unit
  Scenario: The price is asked by the version the deploy label points at
    Given an evaluator whose deploy label points at another version than its latest
    When a save picks that label, drops it, or writes PII detection as a new version
    Then the price is asked when that switches PII detection on, whatever the latest version is

  @integration
  Scenario: Dropping a label asks the price when the latest version is PII detection
    Given an evaluation that is on and follows a label at an LLM judge, and whose latest version is PII detection
    When the member picks the latest version in the editor and saves
    Then the price is asked before anything is written, and the save carries the yes

  @integration
  Scenario: The editor asks the price by the version the picked label points at
    Given an evaluator of the project whose label points at PII detection and whose latest version does not
    When the member picks it with that label for a new evaluation and saves
    Then the price is asked before anything is written, and the save carries the yes

  @integration
  Scenario: The previous drawer asks the price by the version the deploy label points at
    Given the previous drawer and an evaluator whose label points at another version than its latest
    When the member saves with that label
    Then the price is asked when the label's version is PII detection, and only then
    And while the label's version is being read the save waits
    And one that could not be read says so and is read again

  @integration
  Scenario: The previous drawer saves a rename while the versions cannot be read
    Given the previous drawer, an evaluation at a label and versions that could not be read
    When the member saves it with its evaluator and label as they were
    Then it is saved without a question about the price

  @integration
  Scenario: The previous drawer reads no label of an evaluator that was taken off
    Given the previous drawer, an evaluation at a label and versions that could not be read
    When the member removes its evaluator and saves
    Then the drawer asks for an evaluator and does not read the versions again

  @integration
  Scenario: The editor counts the gateway guardrails that name the evaluator
    Given an evaluation that is paused, and a gateway guardrail that names its evaluator itself
    When the member changes the judge to PII detection and saves the version
    Then the price is asked before anything is written, and the save carries no yes for the evaluation

  @integration
  Scenario: The previous drawer goes by what runs, not by an old check type
    Given PII detection that is on, whose evaluator's latest version no longer detects personal data
    When the member gives it a label that points at PII detection and saves
    Then the price is asked before anything is written

  @integration
  Scenario: Picking an evaluator that detects personal data asks for the price too
    Given an evaluator of the project that runs PII detection
    When the member picks it in the editor for a new evaluation, or for one that is on, and saves
    Then the price is asked before anything is written, and the save carries the yes

  @integration
  Scenario: Turning an evaluation into PII detection asks for the price, then for the version
    Given an evaluation that is on with an LLM judge
    When the member changes the judge to PII detection and saves
    Then the price dialog comes first, and the version dialog after the yes
    And the save carries the yes

  @integration
  Scenario: The evaluator page asks the price before a version starts PII detection
    Given an evaluator an online evaluation or guardrail that is on uses, and that does not detect PII
    When the member changes it to PII detection on its own page and saves the version
    Then the price is asked before anything is written
    And after the yes the version is written, and the yes is kept on each of them that gets it
    And the yes switches none of them on or off

  @integration
  Scenario: The evaluator page keeps the yes until the label is moved
    Given a label an online evaluation runs at could not be moved after the member said yes to the price
    When the member saves again and the label is moved
    Then the yes is kept on that evaluation then, and not before, with no second version

  @integration
  Scenario: The evaluator page writes nothing when the price is declined
    Given the evaluator page asked the price
    When the member cancels it
    Then nothing is written and the save dialog is still open

  @integration
  Scenario: The evaluator page counts the gateway guardrails that name the evaluator
    Given an evaluator that a gateway guardrail names itself, with no online evaluation on it
    When a member saves a version of it that starts PII detection there
    Then the price is asked before anything is written
    And no price is asked for one made on a monitor, or at a label that stays

  @integration
  Scenario: The evaluator page asks the price when it cannot read the gateway guardrails
    Given an evaluator, and gateway guardrails that could not be read or that the member may not see
    When a member saves the first version of it that detects PII, or moves a label from another to it
    Then the price is asked before anything is written
    And a version that detects PII like the ones it replaces asks no price

  @integration
  Scenario: The evaluator page asks no price where no evaluation starts PII detection
    Given the evaluations that get the version are off, keep a label's version or run PII detection already
    When the member saves PII detection on the evaluator page
    Then the version is written without a question

  @integration
  Scenario: The previous drawer shows the price before it switches PII detection on
    Given a project where the online evaluations editor is off, so evaluations open in the drawer
    When the member saves PII detection there and that switches it on
    Then the same dialog shows the price and nothing is written until the yes
    And saving PII detection that is already on asks nothing
