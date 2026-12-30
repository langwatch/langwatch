Feature: The Credits box, the Add credits dialog and the Usage page's credits card

  What an organisation sees of its prepaid credits on LangWatch Cloud (ADR-250,
  dev/docs/adr/250-prepaid-credits-are-spent-first.md; money rules in credits.feature).
  Everything here shows only on Cloud with release_strict_credits or release_model_credits on
  (ADR-252: nobody is refused for credits they cannot buy).

  Rule: Plan & billing has one Credits box for every organisation

    @integration
    Scenario: A free organisation sees a zero balance with Add credits
      Given a free organisation with no credits
      When an admin opens Plan & billing
      Then the Credits box shows a current balance of $0.00 with an Add credits button
      And it says balance updates may lag recent usage
      And the current plan reads Free

    @integration
    Scenario: A usage-billed organisation reads Pay as you go
      Given a Growth organisation billed for its usage
      When an admin opens Plan & billing
      Then the Credits box names the current plan Pay as you go

    @integration
    Scenario: The box shows this month's spend and what expires within 30 days
      Given an organisation that spent $0.84 from credits this month and has $5.00 expiring in 20 days
      When an admin opens Plan & billing
      Then usage this month reads $0.84
      And credits expiring in the next 30 days reads $5.00

    @integration
    Scenario: A balance under $2 is running low
      Given an organisation with $1.50 of credits
      When an admin opens Plan & billing
      Then the balance carries a Running low chip

    @integration
    Scenario: A member who cannot manage the subscription sees the balance but cannot buy
      Given a member without subscription:manage
      When they open Plan & billing
      Then they see the balance
      And Add credits is unavailable, saying only admins and Billing members can add credits

    @integration
    Scenario: A credits read that fails is said, not hidden
      Given billing cannot read the organisation's credits
      When an admin opens Plan & billing
      Then an error banner says the credits could not be loaded, with Try again

    @integration
    Scenario: With both release flags off there is no Credits box
      Given release_strict_credits and release_model_credits are off for the organisation
      When an admin opens Plan & billing
      Then no Credits box is shown

    @integration
    Scenario: With only release_model_credits on the Credits box shows
      Given release_model_credits is on and release_strict_credits is off for the organisation
      When an admin opens Plan & billing
      Then the Credits box is shown with Add credits

    @integration
    Scenario: The box promises only what released credits pay for
      Given only release_strict_credits is on, then only release_model_credits, then both
      When an admin opens Plan & billing
      Then the box says credits pay for Strict PII checks, then for LangWatch models API calls, then for both
      And it never promises a use whose release flag is off

  Rule: The Add credits dialog charges in the page's currency

    @integration
    Scenario: A dollar buyer picks a preset and goes to checkout
      Given an admin of a dollar organisation opens Add credits
      When they pick $50 and continue
      Then credits.buy is called for $50 in USD
      And the browser goes to the checkout address it answered

    @integration
    Scenario: A euro buyer sees euro prices for dollar credits
      Given an admin of a euro organisation opens Add credits
      Then the presets read €10, €25, €50 and €100
      And the dialog says €10 buys $10 of usage

    @integration
    Scenario: A euro buyer types a custom amount in euros
      Given an admin of a euro organisation picks Custom in Add credits
      When they type €30 and continue
      Then the total reads €30.00 excl. VAT
      And credits.buy is called for 30 in EUR, which buys $30 of credits

    @integration
    Scenario: The dialog says credits expire after 12 months
      When an admin opens Add credits
      Then the dialog says credits expire 12 months after purchase

    @integration
    Scenario Outline: A custom amount outside the limits is refused inline
      Given an admin opens Add credits and picks Custom
      When they enter <amount> and continue
      Then an inline error names the limit
      And no checkout is started
      And the continue button stayed enabled

      Examples:
        | amount |
        | 5      |
        | 5001   |

  Rule: Coming back from checkout says what happened

    @integration
    Scenario: A paid checkout shows a success banner with the new balance
      Given an admin returns from a paid credits checkout
      Then a success banner shows the new balance

    @integration
    Scenario: A paid checkout whose purchase is not recorded yet says credits will appear shortly
      Given an admin returns from a paid credits checkout
      And billing has not recorded the purchase yet
      Then a banner says the payment was received and the credits will appear shortly
      And it shows no balance
      And the credits are read again every 2 seconds for up to 30 seconds

    @integration
    Scenario: The credits stop being read again once the purchase lands or the wait ends
      Given an admin returns from a paid credits checkout
      When billing records the purchase, or 30 seconds pass without it
      Then the credits are no longer read again every 2 seconds

    @integration
    Scenario: A paid checkout waits for its own purchase, never another recent one
      Given an admin returns from a paid credits checkout, whose address names its checkout session
      And billing recorded another checkout's purchase a minute ago but not this one
      Then the banner says the credits will appear shortly
      And reopening that address once this purchase is recorded, even minutes later, shows the new balance

    @integration
    Scenario: A paid checkout still unconfirmed after the wait says what happens next
      Given an admin returns from a paid credits checkout, by card or by a method the bank confirms later
      And billing has not recorded the purchase after 30 seconds
      Then the banner says the payment is not confirmed yet, without saying the bank is the cause
      And that credits are added once it is confirmed, and a failure adds none and charges nothing

    @integration
    Scenario: A cancelled checkout says nothing was charged
      Given an admin returns from a cancelled credits checkout
      Then a quiet banner says checkout was cancelled and nothing was charged

    @integration
    Scenario: Add credits opened from Data privacy notes that Strict turns on after payment
      Given an admin pressed Add credits in the Turn on Strict dialog
      When Plan & billing opens with the Add credits dialog
      Then the dialog notes that Strict turns on after payment
      And checkout returns to Data privacy

  Rule: The purchase history shows every purchase with its expiry

    @integration
    Scenario: An expired purchase is struck through with what was left unused
      Given a purchase of $10.00 that expired with $3.40 unused
      When an admin opens Plan & billing
      Then the purchase row is struck through and says $3.40 unused

    @unit
    Scenario: A refunded purchase says it was refunded, not disputed
      Given a purchase whose payment Stripe refunded
      When an admin opens Plan & billing
      Then the purchase row is struck through, says the payment was refunded and carries a Refunded chip

  Rule: The Usage page shows what credits paid

    @integration
    Scenario: The Usage page shows a Paid from credits card
      Given an organisation that spent $0.84 from credits this month with $24.16 left
      When a member opens Usage
      Then a Paid from credits card shows $0.84 spent this month and a $24.16 balance

  Rule: Auto top-up on the screens

    Auto top-up (ADR-253, dev/docs/adr/253-credits-auto-top-up.md; money rules in
    credits-auto-top-up.feature) is offered in Add credits while release_credits_auto_topup is on.
    Turning it on or off needs subscription:manage, the same as buying credits.

    @integration
    Scenario: Ticking Auto top-up shows its terms once, above Continue to checkout
      Given an admin of a dollar organisation opens Add credits with auto top-up offered
      When they tick Auto top-up
      Then the terms are shown once, just above Continue to checkout, and not beside the box
      And the threshold is labelled "Top up below", short enough to sit on one line beside "Monthly limit"
      And the total says the $25.00 of credits are charged $25.00 + VAT now, without repeating the terms

    @integration
    Scenario: Continuing with Auto top-up ticked buys with its threshold and limit
      Given an admin ticks Auto top-up for $25 below $5 with a $100 monthly limit
      When they continue
      Then credits.buy is called for $25 with that threshold and monthly limit

    @integration
    Scenario: Continuing with Auto top-up unticked buys without it
      Given an admin opens Add credits with auto top-up offered
      When they continue without ticking Auto top-up
      Then credits.buy is called without auto top-up

    @integration
    Scenario: The monthly limit follows the amount until it is edited
      Given an admin ticked Auto top-up
      When they pick $100, then type a $300 limit, then pick $50
      Then the limit read $200 after $100 and stays $300 once typed

    @integration
    Scenario: A threshold or monthly limit out of range is refused inline
      Given an admin ticked Auto top-up for $25
      When they enter a $30 threshold and continue
      Then an inline error names the threshold's range
      And no checkout is started and the continue button stayed enabled

    @integration
    Scenario: A euro buyer's auto top-up terms show the charge in euros
      Given an admin of a euro organisation ticks Auto top-up for $25
      Then the terms say the card is charged €25 + VAT for $25 of credits
      And the total says the $25.00 of credits are charged €25.00 + VAT now

    @integration
    Scenario: A euro organisation's Auto top-up row says what its credits are charged
      Given auto top-up is on for a euro organisation, $25 below $5 with a $100 limit, none used
      When an admin opens Plan & billing
      Then the Auto top-up row reads "Below $5, adds $25 of credits (charged €25 + VAT)"
      And it goes on "· up to $100 a month · $0 used this month · Visa ending 4242"

    @integration
    Scenario: Auto top-up is not mentioned while it is not offered
      Given release_credits_auto_topup is off and the organisation never had auto top-up
      When an admin opens Plan & billing and Add credits
      Then the Credits box has no Auto top-up row and the dialog has no Auto top-up box

    @integration
    Scenario: Auto top-up that is off says how to turn it on
      Given auto top-up is offered and off
      When an admin opens Plan & billing
      Then the Auto top-up row reads Off and says to tick Auto top-up when adding credits

    @integration
    Scenario: Running low is not shown while auto top-up is on
      Given auto top-up is on and the balance is $1.50
      When an admin opens Plan & billing
      Then the balance carries no Running low chip

    @unit
    Scenario: Running low still shows while auto top-up's release flag is off
      Given an agreement is on, the release flag is off and the balance is $1.50
      When an admin opens Plan & billing
      Then the balance carries the Running low chip, since nothing tops it up

    @integration
    Scenario: A declined card says auto top-up is off and how to turn it on again
      Given auto top-up was turned off because the card was declined
      When an admin opens Plan & billing
      Then an error banner says the card was declined and to add credits with Auto top-up ticked

    @integration
    Scenario: A reached monthly limit says when top-ups resume
      Given auto top-up is on and this month's limit is reached
      When an admin opens Plan & billing
      Then a banner says the limit is reached and top-ups resume on the 1st of next month, UTC

    @integration
    Scenario: An admin turns auto top-up off from the Credits box
      Given auto top-up is on
      When an admin presses Turn off and confirms
      Then credits.turnOffAutoTopUp is called and the credits are read again
      And pressing Turn off then cancelling calls nothing

    @integration
    Scenario: A member without subscription:manage sees auto top-up but cannot turn it off
      Given auto top-up is paused waiting on an invoice
      When a member without subscription:manage opens Plan & billing
      Then they see the Auto top-up row and the paused banner
      And there is no Turn off button and no Confirm payment link
