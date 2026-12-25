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
    Given an organization with the paid plan, and one without it
    When the move runs on each
    Then the PII evaluation is off in both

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
  Scenario: PII detection switched on without a yes has none saved
    Given an organization with the paid plan
    When the API, the MCP server or the CLI switches PII detection on
    Then it is on and no yes is saved

  @unit
  Scenario: The move clears a yes to the price
    Given PII detection that is on with a yes
    When the move switches it off
    Then its yes is gone

  # --- On the page ---

  @integration
  Scenario: PII detection that is on without a yes offers its price again
    Given PII detection that is on with no yes to its price
    When a member opens the list or its page
    Then it offers to confirm the price, in the same dialog
    And confirming saves the yes and leaves it on

  @integration
  Scenario: A PII guardrail that is off says what that means
    Given a PII guardrail that is off
    When a member opens its page or the price dialog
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
  Scenario: The dialog waits until it knows PII detection can run
    Given PII detection that is off
    When a member switches it on and whether it can run is still being read, or cannot be read
    Then the dialog switches nothing on until the read answers
    And a read that failed is said so, with a button to try again

  @integration
  Scenario: Saving a new PII evaluation shows its price first
    Given a new evaluation that judges with PII detection
    When the member saves it
    Then a dialog shows the price and nothing is written yet
    And confirming saves the evaluation
