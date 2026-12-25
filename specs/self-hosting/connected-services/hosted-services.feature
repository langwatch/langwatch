Feature: Hosted services on the gateway host
  LangWatch serves the hosted services itself, so it meters them itself. A
  connected install is never asked to report its own hosted usage.

  The gateway authenticates the caller, checks that the license is entitled to
  the service and that the organization's budget has room, and only then hands
  the request to the one classifier LangWatch Cloud uses. Spend is recorded at
  the list rate under the customer organization.

  As the operator of a connected self-hosted install
  I want hosted services to be metered and capped on the LangWatch side
  So that I can see what I use and can never be invoiced past the cap I agreed

  Background:
    Given LangWatch Cloud with the gateway running
    And customer organization "ACME" with an active registered license
    And "ACME" has a prepaid commit of 1000 USD and a budget equal to it

  # ============================================================================
  # POST /v1/instant-evals/classify
  # ============================================================================

  @integration
  Scenario: A classify call is judged and metered under the customer organization
    Given the license is entitled to "instant_evals"
    When the install sends a text and its questions to the classify route
    Then it receives the verdicts and the input tokens that were judged
    And a spend row of request type "instant_eval" is recorded under "ACME" at the list rate
    And the row names the managed key of that license

  @unit
  Scenario: The customer is charged the list rate and never sees the provider cost
    When a classify call judging 1,000,000 input tokens is recorded
    Then the recorded cost is the list rate for 1,000,000 input tokens
    And the response carries no provider cost

  @unit
  Scenario: A hosted judgement that was routed is charged at the summed cost of its calls
    Given LangWatch Cloud's route table names no hosted classifier, so the call was routed
    When the judgement names what its calls cost
    Then the customer is charged that cost at the markup, not its input tokens at the list rate

  @unit
  Scenario: A hosted judgement that was routed is metered whatever way it ends
    Given a hosted call that was routed
    When it is stopped after some of its calls were paid, or its cost names no input tokens,
      or the judge gave up on one of its sends and that send's cost came later
    Then what it spent is still metered under the calling key
    And a call that cost nothing is not metered

  @unit
  Scenario: A license without the entitlement is refused
    Given the license is not entitled to "instant_evals"
    When the install calls the classify route
    Then the call is refused with code "connect_service_not_entitled"
    And nothing is judged and nothing is recorded

  @unit
  Scenario: A connected customer is governed by its contract budget, not the free allowance
    Given "ACME" has no LangWatch Cloud subscription
    And "ACME" has spent more than the free Instant Evals allowance
    When the install calls the classify route within its budget
    Then the call is judged

  @unit
  Scenario: The budget is a hard stop
    Given "ACME" has spent its whole budget
    When the install calls the classify route
    Then the call is refused with status 402 and code "budget_exceeded"
    And nothing is judged and nothing is recorded

  @unit
  Scenario: A request that is too large is refused before it is judged
    When the install sends a text larger than the classifier accepts
    Then the call is refused as too large
    And nothing is recorded

  @unit
  Scenario: A judge that skips reports the reason and costs nothing
    Given the judge is rate limited upstream
    When the install calls the classify route
    Then the response reports the skip reason
    And no spend is recorded for the skipped request

  @unit
  Scenario: Judged text is not stored
    When a classify call completes
    Then the judged text and the questions are not written to any LangWatch store
    And the spend row holds token counts and cost only

  @unit
  Scenario: Many classify calls are metered as one spend row per license
    When an install makes many classify calls within a few seconds
    Then one spend row is written for that license's managed key
    And it carries the summed tokens, the summed cost and the number of calls

  @unit
  Scenario: Spend that could not be written is kept and written later
    Given the spend pipeline is not accepting writes
    When classify calls are judged
    Then their spend is written once the pipeline accepts writes again
    And a batch tried again keeps its id, so one that had landed is not billed twice

  @integration
  Scenario: A caller cannot name another customer's key in its request
    When the install sends another key id and organization id inside its request body
    Then the spend is still recorded under its own managed key

  # ADR-220 decision 11: the gateway's call names no person, so the door judges the customer
  # organization the gateway signed into the envelope, never anything inside the payload.
  @unit
  Scenario: A classify call is judged by the customer organization the gateway resolved
    Given the hosted installation sends email
    When the gateway forwards a classify call for a resolved customer organization
    Then the door asks whether that organization holds a confirmed member before it is judged
    And an organization holding none is refused with code "email_confirmation_required"
    And a call that also names a project is judged by the organization it is charged to

  # ============================================================================
  # GET /v1/usage
  # ============================================================================

  @unit
  Scenario: A connected install reads its usage
    Given "ACME" has spent 120 USD of its 1000 USD budget this term
    When the install reads the usage route
    Then it sees 120 USD spent, a cap of 1000 USD and 880 USD of credit remaining
    And it sees the period the figures cover
    And it sees "instant_evals" among its entitled services

  @unit
  Scenario: The install parses the usage answer it is given
    Given a connected install with a contract budget
    When the install reads the usage route
    Then every field the install requires is present in the answer
    And a field the host stops sending fails the host's own suite

  @unit
  Scenario: A virtual key reads its usage too
    Given a Cloud project with a virtual key and a budget
    When a call with that virtual key reads the usage route
    Then it sees the spend and the cap of the budgets that apply to that key
    And it sees no entitled services, because a virtual key is not a license

  @unit
  Scenario: Usage says so when live spend is not available
    Given the spend ledger cannot be read
    When the install reads the usage route
    Then the response marks spend as unavailable
    And it does not report zero spent

  @unit
  Scenario: Usage without any budget reports no cap
    Given an organization with no budget
    When the usage route is read
    Then the cap and the remaining credit are reported as not set

  # ============================================================================
  # PUT /v1/budget
  # ============================================================================

  @integration
  Scenario: A customer lowers its own cap
    When the install sets the cap to 400 USD
    Then the budget of "ACME" is 400 USD
    And the usage route reports the new cap

  @unit
  Scenario: A cap above the prepaid commit is refused when overage is off
    Given on-demand overage is not enabled for "ACME"
    When the install sets the cap to 1500 USD
    Then the request is refused with code "connect_budget_above_contract_maximum"
    And the refusal states the maximum of 1000 USD

  @unit
  Scenario: A cap may reach the commit plus the agreed overage maximum
    Given on-demand overage is enabled for "ACME" up to 500 USD
    When the install sets the cap to 1500 USD
    Then the budget of "ACME" is 1500 USD

  @unit
  Scenario: A cap above the commit plus the overage maximum is refused
    Given on-demand overage is enabled for "ACME" up to 500 USD
    When the install sets the cap to 1501 USD
    Then the request is refused with code "connect_budget_above_contract_maximum"

  @unit
  Scenario: A cap below what is already spent stops further use
    Given "ACME" has spent 120 USD
    When the install sets the cap to 100 USD
    Then the budget of "ACME" is 100 USD
    And the next classify call is refused with status 402

  @unit
  Scenario: A virtual key cannot change a budget through this route
    When a call with a virtual key sets the cap
    Then the request is refused because only a license may change its contract cap here

  @unit
  Scenario: A cap that is not a positive amount is refused
    When the install sets the cap to a negative amount
    Then the request is refused as invalid
