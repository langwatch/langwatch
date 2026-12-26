Feature: Langy asks before it switches on something that spends
  When Langy creates an online evaluation, turns templates on or enables one that is off, the
  organization starts paying for what it judges. The platform runs that request only after the
  person clicked Yes on a card for exactly that request, in the same conversation. It is the card
  that specs/langy/langy-delete-confirmation.feature shows before a delete, with the same rules: a
  typed "yes" never counts, one click covers one request, and other keys are not asked.

  Background:
    Given a conversation whose Langy key is bound to it

  @unit
  Scenario: Creating an online evaluation waits for a click
    When Langy creates an online evaluation "Angry customers" with a daily limit of 5 USD
    Then the request is refused with langy_confirmation_required
    And a card asks "Create monitor "Angry customers"? It stops at USD 5 a day." with the options Yes and No
    And nothing is created

  @unit
  Scenario: The card says when there is no daily limit
    When Langy creates an online evaluation with no daily limit
    Then the card says it has no daily limit

  @unit
  Scenario: A click on Yes lets the same create run once
    Given the person clicked Yes on the card for the online evaluation
    When Langy sends the same create twice
    Then the first create runs
    And the second is refused with langy_confirmation_required

  @unit
  Scenario: A click does not cover a create that says something else
    Given the person clicked Yes on the card for a daily limit of 5 USD
    When Langy sends the create with a daily limit of 500 USD
    Then the request is refused with langy_confirmation_required
    And a second card asks about 500 USD

  @unit
  Scenario: Turning templates on waits for one click for all of them
    When Langy turns on two templates that cost and one that costs nothing
    Then the request is refused with langy_confirmation_required
    And one card names the three templates and says they stop at USD 2 a day together
    And no evaluator and no online evaluation is created

  @unit
  Scenario: Templates that cannot be turned on show no card
    When Langy turns on a template that needs a span without naming one
    Then the request is refused for the missing span
    And no card is shown

  @unit
  Scenario: Enabling an online evaluation waits for a click
    Given an online evaluation that is off
    When Langy enables it, by the toggle or by an update
    Then the request is refused with langy_confirmation_required
    And the card names the online evaluation and its daily limit
    And it stays off

  @unit
  Scenario: A click to enable does not cover other changes sent with it
    Given the person clicked Yes on the card to enable an online evaluation
    When Langy enables it and removes its daily limit in the same update
    Then the request is refused with langy_confirmation_required
    And a second card says it has no daily limit

  @unit
  Scenario: A change that starts nothing asks for no click
    When Langy renames an online evaluation that is off
    And Langy enables one that is already on
    Then both requests run
    And no card is shown

  @unit
  Scenario: Switching one off still asks its own question
    When Langy disables an online evaluation by an update
    Then the card asks whether to disable it, and says nothing about a daily limit

  @unit
  Scenario: Other keys switch things on without a click
    When a person's own API key creates an online evaluation, turns templates on and enables one
    Then all three requests run
    And no card is shown

  @unit
  Scenario: A key that belongs to no conversation cannot switch anything on
    Given a Langy key with no conversation bound to it
    When Langy creates an online evaluation
    Then the request is refused with langy_confirmation_required
    And no card is shown

  @unit
  Scenario: Only a route that spends can ask this question
    When a route asks for the click before spending and does not say that it spends
    Then the build stops

  @unit
  Scenario: Staff access is not refused for switching something on
    Given a staff key on a route that asks Langy before spending
    When the staff gate is told about the request
    Then it is told that the route spends
    And it is not told that the request removes or disables a record
