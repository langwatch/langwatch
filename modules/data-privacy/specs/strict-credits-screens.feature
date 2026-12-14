Feature: Turning Strict on says who pays for it

  With prepaid credits (ADR-250) the Turn on Strict dialog and the Strict card say who pays:
  credits first, then the monthly bill for usage-billed organisations. Billing answers through
  its browser client; Data privacy never reads billing itself. Shown only on LangWatch Cloud with
  release_strict_credits on; off, every word is as before.

  Rule: The Turn on Strict dialog names the payer

    @integration
    Scenario: A free organisation with no credits is asked to add credits
      Given a free organisation with a $0.00 balance
      When an admin picks Strict
      Then the dialog adds that Strict is paid from credits and the balance is $0.00
      And its button is Add credits

    @integration
    Scenario: Add credits goes to Plan & billing with the dialog open
      Given the Turn on Strict dialog asks a free organisation with $0.00 to add credits
      When the admin presses Add credits
      Then Plan & billing opens with Add credits open, started from Data privacy
      And Strict is not turned on yet

    @integration
    Scenario: An organisation with credits is told they pay for Strict
      Given a free organisation with $25.00 of credits
      When an admin picks Strict
      Then the dialog says it is paid from your credits with $25.00 left
      And its button is Turn on Strict

    @integration
    Scenario: A usage-billed organisation with credits is told credits come first
      Given a Growth organisation billed for its usage with $25.00 of credits
      When an admin picks Strict
      Then the dialog says credits are used first, then the monthly bill

    @integration
    Scenario: A usage-billed organisation with no credits sees the pay-as-you-go words
      Given a Growth organisation billed for its usage with $0.00 of credits
      When an admin picks Strict
      Then the dialog reads as it does without credits

  Rule: Back from checkout, Strict follows the payment

    @integration
    Scenario: A paid checkout from the dialog turns Strict on
      Given an admin bought credits from the Turn on Strict dialog
      When checkout returns to Data privacy as paid
      Then Strict is turned on and the page says it is paid from credits

    @integration
    Scenario: A cancelled checkout leaves Strict off
      Given an admin left checkout started from the Turn on Strict dialog
      When checkout returns to Data privacy as cancelled
      Then the organisation stays on its level
      And a quiet banner says nothing was charged

  Rule: The Strict card says how it is paid

    @integration
    Scenario: The Strict card shows what credits have left
      Given an organisation on Strict paid from $24.16 of credits
      When an admin opens Data privacy
      Then the Strict card says paid from credits, $24.16 left

    @integration
    Scenario: Credits that ran out put Strict back on the basic check
      Given a free organisation on Strict whose credits ran out
      When an admin opens Data privacy
      Then a banner says credits ran out and Strict is back on the basic check, with Add credits
      And the Strict card says it is on the rule-based check
