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
    Scenario: Back from a paid checkout, the Turn on Strict dialog asks again
      Given an admin bought credits from the Turn on Strict dialog
      When checkout returns to Data privacy as paid
      Then the Turn on Strict dialog opens again with the price and what credits have left
      And nothing is accepted or saved until the admin confirms
      And confirming turns Strict on and says it is paid from credits

    @integration
    Scenario: A paid address alone never turns Strict on
      Given an admin opens Data privacy from a link marked as paid
      When the admin closes the Turn on Strict dialog
      Then no price is accepted and the organisation stays on its level

    @integration
    Scenario: Credits that have not landed yet are waited for, never bought again
      Given checkout returned to Data privacy as paid and the balance still reads $0.00
      When the Turn on Strict dialog opens again
      Then it says the payment was received and the credits will appear shortly
      And its button is Check again, which reads the balance again, never Add credits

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

  Rule: A balance billing could not read is said, never hidden

    @integration
    Scenario: A failed credits read keeps Strict waiting
      Given billing's credits read fails for a free organisation
      When an admin opens Data privacy and picks Strict
      Then a banner says the balance could not be read, with Try again
      And the dialog says the same with Try again, which reads the balance again
      And Strict is not turned on

  Rule: The page reads who pays from billing's credits summary

    @integration
    Scenario Outline: The host turns billing's answer into what the page says
      Given release_strict_credits is on for a Cloud organisation the reader may view
      When billing's credits summary answers <answer>
      Then the page reads the credits as <kind>

      Examples:
        | answer                                 | kind         |
        | credits with $25.00, not usage-billed | credits      |
        | credits with $25.00, pay as you go    | credits      |
        | the monthly bill                       | monthly-bill |
        | nobody                                 | empty        |
        | unknown                                | not-shown    |
        | not available                          | not-shown    |
        | a failed read                          | failed       |

    @integration
    Scenario: With the release flag off, billing is not asked
      Given release_strict_credits is off for the organisation
      When the Data privacy host mounts
      Then billing's credits summary is never read and the page reads the credits as not shown

    @integration
    Scenario: Off Cloud, or without organization:view, billing is not asked
      Given release_strict_credits is on for the organisation
      And the install is not LangWatch Cloud, or the reader lacks organization:view
      When the Data privacy host mounts
      Then billing's credits summary is never read and the page reads the credits as not shown
