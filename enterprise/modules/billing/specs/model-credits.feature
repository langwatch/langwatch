Feature: Prepaid credits pay for calls to LangWatch models

  The prepaid credits of ADR-250 also pay for a customer's API calls to LangWatch models
  (System One and Decisions on a langwatch/* model, through the AI gateway). There is one
  balance: credit purchases minus everything they paid, Strict checks and model calls alike.
  Credits pay first, then the monthly bill for a usage-billed organisation; anyone else is
  refused. The $1 Instant Evals free allowance stays inside the platform and API calls never
  draw from it. ADR-252 (dev/docs/adr/252-prepaid-credits-pay-for-langwatch-models-calls.md).

  The release flag release_model_credits is on by default. Off, a model call is admitted,
  priced and billed exactly as before: it draws the free allowance and the Instant Evals meter.

  Rule: Billing names who pays for a model call

    @unit
    Scenario: An organisation with credits left pays from credits
      Given an organisation with $10 of credits bought and $4 spent
      When billing is asked who pays for a model call
      Then the payer is credits with $6 left

    @unit
    Scenario: A usage-billed organisation at $0 goes on to the monthly bill
      Given a usage-billed organisation with no credits left
      When billing is asked who pays for a model call
      Then the payer is the monthly bill

    @unit
    Scenario: An organisation that never bought credits has nobody paying
      Given a free organisation with no credit purchase
      When billing is asked who pays for a model call
      Then nobody pays and the organisation has never bought credits

    @unit
    Scenario: An organisation whose credits are spent has nobody paying
      Given a free organisation that bought $10 of credits and spent all of it
      When billing is asked who pays for a model call
      Then nobody pays and the organisation has bought credits before

    @unit
    Scenario: A balance that cannot be read is never free
      Given a free organisation whose balance cannot be read
      When billing is asked who pays for a model call
      Then the payer is unknown

    @unit
    Scenario: Off LangWatch Cloud the licence decides, not credits
      Given an install that is not LangWatch Cloud
      When billing is asked who pays for a model call
      Then the payer is the licence and no balance is read

  Rule: One balance pays for Strict checks and model calls

    @unit
    Scenario: The balance falls by the priced spend of model calls
      Given an organisation that bought $10 of credits
      And its model calls were priced at $0.75 after the purchase
      When the balance is read
      Then it is $9.25

    @unit
    Scenario: Strict checks and model calls draw the same balance, oldest spend first
      Given an organisation that bought $10 of credits and accepted the Strict price
      And Strict checks priced at $6 and then model calls priced at $6 after the purchase
      When the balance is read
      Then it is $0
      And credits paid $6 of the Strict checks and $4 of the model calls

    @unit
    Scenario: Model calls need no Strict acceptance to draw credits
      Given an organisation that bought $10 of credits and never accepted the Strict price
      And its model calls were priced at $2 after the purchase
      When the balance is read
      Then it is $8

  Rule: The monthly bill charges only what credits did not pay

    @unit
    Scenario: A usage-billed organisation pays model calls from credits first, then the bill
      Given a usage-billed organisation that bought $10 of credits on January 1
      And its model calls were priced at $12 in January
      And its in-platform Instant Evals were priced at $3 in January
      When January's Instant Evals meter is reported
      Then the meter total is $5: the $3 in-platform and the $2 credits did not pay

    @unit
    Scenario: The Strict meter does not count model calls paid from the same balance
      Given a usage-billed organisation that bought $10 of credits and accepted the Strict price
      And model calls priced at $4 and Strict checks priced at $3 in the same month
      When the month's Strict meter is reported
      Then credits paid all $3 of the Strict checks and the Strict meter total is $0

    @unit
    Scenario: A usage-billed organisation with no credits pays model calls on the bill
      Given a usage-billed organisation with no credit purchase
      And its model calls were priced at $2 in January
      When January's Instant Evals meter is reported
      Then the meter total is $2

    @unit
    Scenario: A confirmed model call starts the month's report
      When a model call's spend is confirmed for an organisation
      Then the month's usage report is dispatched for that organisation
