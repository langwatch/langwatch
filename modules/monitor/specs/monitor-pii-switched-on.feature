Feature: PII detection is switched on only with its plan and its price known
  PII detection runs on a paid model. Switching it on needs the paid plan, or the Enterprise licence
  on a self-hosted server. The upgrade's move leaves it on or off as it was.

  PII detection older than its price can be switched on again without a payer: the free simple check
  answers it then (modules/data-privacy/specs/pii-existing-checks-keep-running.feature).

  # --- The move ---

  @unit
  Scenario: The move leaves PII detection on or off as it was
    Given PII evaluations, PII guardrails and a PII monitor without an evaluator row, some on and some off
    And a project that can run PII detection, or has no plan, no licence or no model for it
    When the move runs
    Then the ones that were on stay on and the ones that were off stay off
    And the report notes nothing about it

  # --- Switching it off ---

  @unit
  Scenario: A save that read PII detection on does not undo a switch-off made meanwhile
    Given a save that read PII detection while it was on
    When a member switches it off before that save writes
    Then the save is refused as out of date and starts again from the stored evaluation
    And the evaluation stays off, also when the save says it is on
    And the save asks for no plan, because it switches nothing on

  @unit
  Scenario: A publish that read PII detection on does not undo a switch-off made meanwhile
    Given an experiment's PII detection that is on when it is published again
    When a member switches it off before the publish is written
    Then the publish is stored and PII detection stays off

  # --- Switching it on ---

  @unit
  Scenario: A save that names PII detection as the new judge switches it on
    Given an evaluation that is on with an LLM judge
    When the editor saves it with PII detection as its check type, and the evaluator's version after it
    Then the save needs the paid plan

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

  @unit
  Scenario: No write switches PII detection on before an admin accepted the price
    Given an organization with the plan where no admin has accepted the price of PII checks
    When a member, an API key, the MCP server or the CLI switches PII detection on, creates it on or asks what that would start
    Then the write is refused with "pii_checks_price_admin_only" and nothing is written
    And it can be saved switched off, and an LLM judge is still switched on

  @unit
  Scenario: PII detection older than its price is switched on again without a payer
    Given PII detection made before PII checks needed a payer, that is off, with an evaluator of that time or none
    And an organization without the paid plan, or where no admin has accepted the price
    When a member switches it on, saves it on, or publishes it again from its experiment
    Then it is on
    And so it is when its evaluator's age cannot be read, as its run checks the text then

  @unit
  Scenario: PII detection that is newer than its price is not switched on without a payer
    Given an evaluation that is off, in an organization without the paid plan
    When it was made once the price began, or becomes PII detection only now
    Then switching it on is refused with "pii_model_plan_required"

  @unit
  Scenario: Older PII detection moved to a newer PII evaluator stays older
    Given PII detection older than its price, on or off, in an organization without a payer
    When it is saved with a PII evaluator made after the price began, and its old evaluator is archived or not
    Then the save asks no price, and the simple check goes on answering it
    And it keeps its age through later moves and edits, but a copy of it does not

  @unit
  Scenario: Moving PII detection made since the price does not make it older
    Given PII detection made after the price began, in an organization without a payer
    When it runs an older PII evaluator and is moved to a newer one
    Then the move of one that is on is refused with "pii_model_plan_required"
    And nothing marks it as older, so it cannot be switched on without a payer either

  @unit
  Scenario: PII detection turned into another judge no longer keeps its age
    Given PII detection that kept its age when it was moved
    When it is saved with an evaluator that does not detect PII, and later with a newer one that does
    Or its own evaluator is saved as another judge, and later as PII detection again
    Then it counts as new, and the price is asked

  @unit
  Scenario: PII detection moved before the price by a version without the mark stays older
    Given PII detection that a version without the mark moved to an evaluator that detected PII before the price
    When it is switched on once the price began, in an organization without a payer
    Then it is on, as its evaluator is older than the price

  @unit
  Scenario: Older PII detection that gets its evaluator by an edit stays older
    Given PII detection made before its price with no saved evaluator, in an organization without the paid plan
    When a member renames it or changes its sample rate after the price began, and the save gives it an evaluator
    Then it is still older than the price, and it can be switched on without a payer

  @unit
  Scenario: An LLM judge that became PII detection while it was off is not older
    Given an LLM judge from before the price that is off and has no saved evaluator
    When a member or its experiment turns it into PII detection while it is off, and it is switched on
    Then switching it on is refused with "pii_model_plan_required"

  @unit
  Scenario: PII detection that the model would answer is not switched on before its price
    Given PII detection older than its price that is off
    When the model would answer and charge for it, or a self-hosted server has the model and no licence
    Then switching it on without an accepted price or the licence is refused

  @unit
  Scenario: Switching on PII detection that is on already asks nothing
    Given PII detection that is on, in an organization where no admin has accepted the price
    When it is switched on again
    Then nothing is refused and it stays on

  @unit
  Scenario: Terms that cannot be read refuse the switch and say to try again
    Given an organization with the plan whose terms for PII checks cannot be read
    When a member switches PII detection on
    Then it is refused with "pii_check_terms_unread", which says to try again, and nothing is written

  @unit
  Scenario: Once the price is accepted anyone who may edit switches PII detection on
    Given an organization whose admin accepted the price, or that has PII checks free or by licence
    When a member or an API key switches PII detection on
    Then it is on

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
    Then it is on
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
    Given a self-hosted server with the Enterprise licence, or an organization whose terms make PII checks free
    When a member switches PII detection on
    Then no dialog opens and it is on
    And that also holds when Save is pressed before the server says there is no price
    And nothing offers to confirm a price

  @integration
  Scenario: An organization whose traces LangWatch pays for is asked the price of its checks
    Given an organization whose traces are redacted at LangWatch's cost, where no admin accepted the price of PII checks
    When a member switches PII detection on, or opens the list where it is on
    Then its price is asked, or offered to confirm, by the terms of its checks alone

  @integration
  Scenario: A self-hosted server without the licence says only what it needs
    Given a self-hosted server without the Enterprise licence
    When a member switches PII detection on
    Then the dialog says "PII detection needs an Enterprise licence." and names no price

  @integration
  Scenario: PII detection that is on with no accepted price offers the price again
    Given PII detection on LangWatch Cloud that is on, where no admin has accepted the price
    When a member opens the list or its page
    Then it offers to confirm the price, in the same dialog
    And the page of one older than the price says it runs the free simple check, and that the PII model also finds names and places it misses
    And the page of a newer one says it checks nothing until the PII model is switched on
    And both name the price, with "Use the PII model" for an organization admin and whom to ask for anyone else
    And an admin's yes accepts the price for the organization and writes nothing to the evaluation
    And nothing is offered once the price is accepted

  @integration
  Scenario: The list offers the plan where PII detection needs one
    Given PII detection that is on in an organization whose plan does not include it
    When a member who may edit opens the list
    Then its row says "Upgrade plan" instead of "Confirm price", and opens the same dialog
    And the dialog's title says to upgrade the plan, not to confirm a price
    And it offers the plan also where the price was accepted before the plan ended
    And until the list knows whether the plan includes it, the row offers neither

  @integration
  Scenario: The list offers the licence on a self-hosted server without one
    Given PII detection that is on, on a self-hosted server that has the PII model and no Enterprise licence
    When a member who may edit opens the list
    Then its row and the dialog's title say to activate a license, not to upgrade a plan

  @integration
  Scenario: The list offers to contact us where no bill can charge for PII detection
    Given PII detection that is on in an organization that accepted the price and that we cannot charge yet
    When a member who may edit opens the list
    Then its row says "Contact us", as the dialog it opens does, in its title and on its button

  @integration
  Scenario: An admin accepts the price for the organization where a check is switched on
    Given an organization where no admin has accepted the price of PII checks
    When an organization admin switches PII detection on, or saves it switched on, and says yes to the price
    Then the dialog said that from now on the organization pays for its PII checks: online evaluations, gateway guardrails and API calls, and that checks pause for the month at about its monthly maximum
    And that maximum is in the currency of the price, so a euro organization reads "Checks pause for the month at about €85." where the maximum is $100
    And the price is accepted for the whole organization first, and then the check is switched on
    And no other check in the organization asks an admin again

  @integration
  Scenario: A price that could not be accepted switches nothing on
    Given an organization admin who said yes to the price
    When the yes is refused or fails, and a second yes could work
    Then a notice says why, nothing is switched on and the dialog stays open
    And while the yes is on its way the dialog cannot be cancelled or closed

  @integration
  Scenario: A price that no bill can charge closes the dialog
    Given an organization admin who said yes to the price
    When it is refused because LangWatch cannot charge the organization for it yet
    Then the notice says so and names support@langwatch.ai once
    And the dialog closes, since a second yes would be refused too, and nothing is switched on

  @integration
  Scenario: A member who may not accept the price is told to ask an admin
    Given an organization where no admin has accepted the price of PII checks
    When a member who is not an organization admin switches PII detection on
    Then the dialog shows the price and says to ask an organization admin to accept it
    And from the editor and the drawer the evaluation can be saved switched off
    And the editor does not offer that when another evaluation that is on or a gateway guardrail runs the evaluator it would change

  @integration
  Scenario: PII checks paused at the monthly maximum say until when
    Given an organization that reached its monthly maximum for PII checks
    When a member opens the list or the page of PII detection that is on
    Then the list says "Monthly maximum reached" and the page says how much of the maximum is used and on which day checks start again
    And both amounts are in the currency the organization pays in, and while that is not known the page names no amount
    And a member who may not see the organization's plan reads no amount, never one in the currency detected for them
    And an evaluation's page says that until then, traces are not checked
    And a guardrail's page says it lets everything through until then

  @integration
  Scenario: PII detection that is on says why it cannot run
    Given PII detection on a self-hosted server without the licence, or an organization whose plan does not include it
    When a member opens its page
    Then the page of one that is on says why it cannot run, with a button to the plan or licence page
    And a member who may not change the plan or licence is told whom to ask instead
    And an evaluation's page says that until then, traces are not checked
    And a guardrail's page says it lets everything through until then
    And where it is older than the price, on LangWatch Cloud, both say instead that it runs the free simple check, and that the PII model also finds names and places it misses
    And the page of one that is off says none of it

  @integration
  Scenario: PII detection that is on and checks nothing says so in its status
    Given PII detection made after its price that is on in an organization without a payer, or any at the monthly maximum
    When a member opens the list or its page
    Then its status reads "Not checking" in the warning colour instead of "Active", and its switch still works
    And one older than the price, which runs the simple check, reads "Active"

  @unit
  Scenario: A page is told whether PII detection is older than its price
    Given PII detection made before its price, whose evaluator was an LLM judge until after it
    When a member opens the list or its page
    Then the answer says it is not older than the price, so its status reads "Not checking"
    And one that detected PII before the price is said to be older
    And so is a newer one that is on and runs an evaluator that did, as its checks run the simple check
    And that newer one is not while it is off, as it needs a payer to be switched on

  @unit
  Scenario: The page is told what the organization used of its maximum
    Given an organization that reached its monthly maximum for PII checks
    When a page asks for the terms of its PII checks
    Then the answer names the maximum, this month's use and when checks start again
    And a member who may not see cost gets when checks start again without either amount

  @integration
  Scenario: PII checks paused at the monthly maximum can be edited and switched on
    Given an organization that reached its monthly maximum for PII checks
    When a member who may edit saves or switches on PII detection
    Then nothing says PII detection cannot run here, and it is saved

  @integration
  Scenario: A PII model that cannot run is said also at the monthly maximum
    Given an organization at its monthly maximum, where the PII model cannot run for another reason
    When a member picks PII detection in the editor
    Then the page says that reason

  @unit
  Scenario: A page left open reads the terms again when the checks start again
    Given PII checks paused until the end of the month
    When the page stays open
    Then the terms are read again every hour, and right after the pause ends

  @integration
  Scenario: The page shows an accepted price before it reads the terms again
    Given PII detection that is on and whose price is still to accept
    When an admin accepts the price
    Then the terms the page holds say the price is accepted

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
    Then the dialog says it needs a paid plan, offers "Upgrade plan" and has no button to switch it on
    And a member who may not change the plan is told whom to ask instead

  @integration
  Scenario: The dialog offers the simple check to PII detection older than its price
    Given PII detection made before its price that is off, in an organization without a payer
    When a member switches it on from the list or its page, or saves it on in the editor
    Then the dialog offers the free simple check, and beside it the plan page or the price of the PII model
    And it says that the PII model also finds names and places the simple check misses
    And choosing it switches it on without accepting the price
    And where the terms or the price cannot be read, a button reads them again
    And it is not offered for a newer one, on a self-hosted server without the licence, or where the model would answer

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
    And it is not asked when PII detection was already on, or when it is off

  @unit
  Scenario: The price is asked by the version the deploy label points at
    Given an evaluator whose deploy label points at another version than its latest
    When a save picks that label, drops it, or writes PII detection as a new version
    Then the price is asked when that switches PII detection on, whatever the latest version is

  @integration
  Scenario: Dropping a label asks the price when the latest version is PII detection
    Given an evaluation that is on and follows a label at an LLM judge, and whose latest version is PII detection
    When the member picks the latest version in the editor and saves
    Then the price is asked before anything is written

  @integration
  Scenario: The editor asks the price by the version the picked label points at
    Given an evaluator of the project whose label points at PII detection and whose latest version does not
    When the member picks it with that label for a new evaluation and saves
    Then the price is asked before anything is written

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
    Then the price is asked before anything is written

  @integration
  Scenario: The previous drawer goes by what runs, not by an old check type
    Given PII detection that is on, whose evaluator's latest version no longer detects personal data
    When the member gives it a label that points at PII detection and saves
    Then the price is asked before anything is written

  @integration
  Scenario: Picking an evaluator that detects personal data asks for the price too
    Given an evaluator of the project that runs PII detection
    When the member picks it in the editor for a new evaluation, or for one that is on, and saves
    Then the price is asked before anything is written

  @integration
  Scenario: Turning an evaluation into PII detection asks for the price, then for the version
    Given an evaluation that is on with an LLM judge
    When the member changes the judge to PII detection and saves
    Then the price dialog comes first, and the version dialog after the yes

  @integration
  Scenario: The evaluator page asks the price before a version starts PII detection
    Given an evaluator an online evaluation or guardrail that is on uses, and that does not detect PII
    When the member changes it to PII detection on its own page and saves the version
    Then the price is asked before anything is written
    And after the yes only the version is written

  @integration
  Scenario: An accepted price holds when a label could not be moved
    Given an admin accepted the price while saving a version of PII detection that also moves a label
    When the version is saved, the label is not, and a later save moves it
    Then the price is not asked again, as the yes counts for the whole organization

  @integration
  Scenario: The evaluator page saves PII detection older than its price without the plan
    Given a saved evaluator that detected PII before its price, in an organization without the plan
    When a member changes it on its own page and saves the version
    Then the version is written, and the page says the free simple check runs
    And for a newer evaluator the page says PII detection needs the plan, and writes nothing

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
  Scenario: Moving a deploy label to PII detection asks for the price
    Given an evaluator whose label points at a version that does not detect personal data
    When a member moves the label to one that does, in the evaluator's history
    Then the price is asked before the label moves, and closing the question moves none
    And no price is asked when the label's version detects personal data already

  @integration
  Scenario: Closing the deploy dialog drops a label move that is still asked about
    Given a label move to PII detection whose price is still asked, or still being read
    When the member closes the deploy dialog
    Then the question closes with it and no label moves

  @integration
  Scenario: A label asks the price only where something follows it
    Given a deploy label that is about to move to a version that detects personal data
    When an online evaluation that is on or a gateway guardrail follows the label
    Then the price is asked before the label moves
    And a label that none of them follows moves without a question, for every member
    And the price is asked when either list cannot be read or the member may not see it

  @integration
  Scenario: The previous drawer shows the price before it switches PII detection on
    Given a project where the online evaluations editor is off, so evaluations open in the drawer
    When the member saves PII detection there and that switches it on
    Then the same dialog shows the price and nothing is written until the yes
    And saving PII detection that is already on asks nothing
