Feature: A platform call reserves its price against every budget it falls under
  Before a call, a caller inside the platform reserves its expected price. A budget's standing is
  its last ledger reading plus every amount that reading could not have seen, so a slow ledger
  never lets a limit be passed. The ledger stays the only spent total (ADR-275).

  Background:
    Given an organization with a blocking budget of 1.00 USD

  @integration
  Scenario: A burst cannot pass a limit
    Given nothing is spent
    When 100 calls each reserve 0.05 USD at the same moment
    Then 20 are granted and 80 are refused because of calls in flight

  @integration
  Scenario: One refusal grants nothing on the other budgets
    Given the call also falls under a project budget with nothing left
    When it reserves
    Then it is refused by the project budget
    And the organization budget holds nothing for it

  @integration
  Scenario: A settled call counts until its ledger row lands
    Given a call settled at 1.00 USD and its row has not reached the ledger
    When another call reserves
    Then it is refused

  @integration
  Scenario: A row that lands during a ledger reading is counted
    Given a ledger reading that began before a call's row landed
    When another call reserves against that reading
    Then the landed amount still counts

  @integration
  Scenario: A landed row is counted once
    Given a call of 0.40 USD whose row landed before the last ledger reading began
    When another call reserves
    Then the budget stands at 0.40 USD

  @integration
  Scenario: A reservation whose worker died lapses
    Given a call that reserved 16 minutes ago and never settled
    When another call reserves
    Then the lapsed amount no longer counts

  @unit
  Scenario: A budget limited to one provider ignores calls to another
    Given the budget counts only one provider
    When a call to another provider reserves
    Then that budget neither holds nor refuses it

  @unit
  Scenario: A warning budget never refuses
    Given the budget only warns and is spent
    When a call reserves
    Then it is granted

  @unit
  Scenario: The ledger alone decides when the reservation store cannot be reached
    Given the reservation store cannot be reached
    When a call reserves against a budget the ledger says is spent
    Then it is refused

  @integration
  Scenario: The last reading decides when the ledger cannot be read
    Given the ledger cannot be read
    And the last reading plus the held amounts reach the limit
    When a call reserves
    Then it is refused

  @unit
  Scenario: A call goes ahead when neither can be reached
    Given neither the reservation store nor the ledger can be reached
    When a call reserves
    Then it is granted and the failure is logged

  @integration
  Scenario: One hidden key per project
    When two workers reserve for a project's first online evaluation at once
    Then the project has one "Online evaluations" key
    And it is in no key list and no key count
    And no secret resolves to it
    And it cannot be edited, revoked or deleted by a person

  @integration
  Scenario: The hidden key can carry a budget
    When an admin sets a budget on a project's online evaluations
    Then only that project's online evaluations are charged to it and stopped by it
