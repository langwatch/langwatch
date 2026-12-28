Feature: Prepaid credits pay for calls to LangWatch models

  The prepaid credits of ADR-250 also pay for a customer's API calls to LangWatch models
  (System One and Decisions on a langwatch/* model, through the AI gateway). There is one
  balance: credit purchases minus everything they paid, Strict checks and model calls alike.
  Credits pay first, then the monthly bill for a usage-billed organisation; anyone else is
  refused. The $1 Instant Evals free allowance stays inside the platform and API calls never
  draw from it. ADR-252 (dev/docs/adr/252-prepaid-credits-pay-for-langwatch-models-calls.md).

  The release flag release_model_credits is off by default until launch. Off, a model call is
  admitted, priced and billed exactly as before: it draws the free allowance and the Instant
  Evals meter. Credits are sold, and the Credits box shows, when either release_model_credits or
  release_strict_credits is on, so nobody is refused for credits they cannot buy.

  Rule: Nobody is refused for credits they cannot buy

    @unit
    Scenario: The model credits flag is off by default, on Cloud and self-hosted
      When the release flags are read with no operator rule
      Then release_model_credits is off on LangWatch Cloud and on a self-hosted install
      And the browser may read it

    @unit
    Scenario: Credits are sold when only release_model_credits is on
      Given release_model_credits is on and release_strict_credits is off for an organisation
      When billing asks whether credits are released for it
      Then they are released, so a purchase opens and the Credits box is available

    @unit
    Scenario: Credits are not sold with both release flags off
      Given release_model_credits and release_strict_credits are both off for an organisation
      When billing asks whether credits are released for it
      Then they are not released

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
    Scenario: A purchases read that fails follows the failed balance rule
      Given an organisation whose credit purchases cannot be read
      When billing is asked who pays for a model call
      Then the payer is the monthly bill when it is usage-billed and unknown otherwise
      And no error reaches the caller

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

    @unit
    Scenario: Any credit bought pays for Strict checks and model calls alike
      Given an organisation that accepted the Strict price long ago
      And it bought $5 of credits while only release_model_credits was on
      And Strict checks priced at $1 were recorded after the purchase
      When the balance is read
      Then it is $4 for Strict routing, for model calls and on the Credits box alike

    @unit
    Scenario: Strict checks and model calls are paid in the order they happened
      Given an organisation that bought $10 of credits on January 1st and $10 on January 2nd
      And model calls priced at $1 on January 3rd and Strict checks priced at $9 on January 4th
      And credits paid all $9 of the Strict checks on January 5th
      When model calls priced at $15 on January 10th are reported in January
      Then credits still pay all $9 of the Strict checks
      And they pay $11 of the $16 of model calls

    @unit
    Scenario: On a day with both, Strict checks are paid before that day's model calls
      Given an organisation with $10 of credits
      And on one UTC day a model call priced at $1 at 00:10, Strict checks priced at $8 at 00:30
      And a model call priced at $10 at 23:00
      When the day is allocated
      Then credits pay all $8 of the Strict checks
      And they pay $2 of the $11 of model calls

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
    Scenario: Two meters with different windows never take the same credits twice
      Given a usage-billed organisation that bought $10 of credits on January 1
      And model calls priced at $1 on January 2 and $5 on January 21
      And Strict checks priced at $6 on January 20, with the Strict price line added January 15
      When January is reported
      Then the two meters bill $2 between them: $12 of spend less the $10 credits paid

    @unit
    Scenario: A later month never takes again the credit an earlier month counted
      Given $10 of credits bought on December 1st
      And model calls priced at $1 on December 2nd and Strict checks priced at $6 on December 20th
      And December was reported with $7 paid by credits
      When model calls priced at $5 on January 21st are reported in January
      Then credits pay $3 of them, so the two months take $10 and $2 is billed

    @unit
    Scenario: A confirmed model call starts the month's report
      When a model call's spend is confirmed for an organisation
      Then the month's usage report is dispatched for that organisation
