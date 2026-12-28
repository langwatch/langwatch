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
    Then its PII detection stays on
    And the report notes "pii_left_on" for it

  @unit
  Scenario: Terms that cannot be read leave PII detection for the next pass
    Given PII detection that is on, in an organization whose terms cannot be read
    When the move runs
    Then nothing is written on it, the report says "pii_terms_unreadable" and the organization is held as pending
    And every other evaluation moves
    And the next pass that reads the terms decides it

  @unit
  Scenario: The move leaves PII detection on where a self-hosted server can run it
    Given a self-hosted server with the Enterprise licence and a PII model
    When the move runs
    Then its PII evaluation and its PII guardrail stay on and the report notes "pii_left_on" for each

  @unit
  Scenario: The move says why it switches PII detection off on a self-hosted server
    Given a self-hosted server without a PII model, or without the Enterprise licence
    When the move runs
    Then its PII evaluation and its PII guardrail are off
    And the report notes "pii_switched_off" with "pii_model_missing" or "pii_licence_missing" for each

  @unit
  Scenario: A move that cannot read what a self-hosted server runs switches nothing off
    Given a self-hosted server whose licence cannot be read
    When the move runs
    Then its PII evaluation and its PII guardrail stay on and the report says "pii_terms_unreadable" for each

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

  @unit
  Scenario: No write switches PII detection on before an admin accepted the price
    Given an organization with the plan where no admin has accepted the price of PII checks
    When a member, an API key, the MCP server or the CLI switches PII detection on, creates it on or asks what that would start
    Then the write is refused with "pii_checks_price_admin_only" and nothing is written
    And it can be saved switched off, and an LLM judge is still switched on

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
    And an admin's yes accepts the price for the organization and writes nothing to the evaluation
    And nothing is offered once the price is accepted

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
    And an evaluation's page says traces until then are not checked
    And a guardrail's page says it lets everything through until then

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
  Scenario: A missing PII model is said also at the monthly maximum
    Given an organization at its monthly maximum, on a server with no PII model
    When a member picks PII detection in the editor
    Then the page says the server has no PII model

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
