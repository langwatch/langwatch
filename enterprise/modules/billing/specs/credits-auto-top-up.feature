Feature: Auto top-up buys the same credits again when spend takes the balance below a threshold

  An organisation that ticks Auto top-up while buying credits agrees that, when billable spend
  leaves its balance under a threshold, LangWatch charges the card saved at that checkout the same
  amount plus tax on a one-off invoice, at most a monthly limit. ADR-253
  (dev/docs/adr/253-credits-auto-top-up.md). The release flag release_credits_auto_topup is off by
  default; off, nothing is offered and nothing is charged.

  Rule: Turning it on is a purchase with the box ticked, and the agreement is recorded

    @unit
    Scenario: The box is unticked and prefilled
      When the Add credits dialog opens for $25 with auto top-up offered
      Then the auto top-up box is unticked
      And the threshold is prefilled at $5 and the monthly limit at $100

    @unit
    Scenario: The monthly limit is prefilled at twice a large amount
      When the monthly limit for a $250 auto top-up is prefilled
      Then it is $500

    @integration
    Scenario: A purchase with auto top-up ticked saves a card for off-session use
      Given the auto top-up flag is on for the organisation
      When an owner buys $25 of credits with auto top-up below $5 and a $100 monthly limit
      Then the checkout saves the card for off-session use and takes cards only
      And the checkout carries the threshold, the limit and the terms version

    @unit
    Scenario: A purchase without the box ticked saves no card
      When an owner buys $25 of credits with auto top-up unticked
      Then the checkout does not save the card

    @unit
    Scenario: A threshold below $5 or above the amount is refused by name
      When an owner buys $25 of credits with auto top-up below $30
      Then it is refused with auto_top_up_threshold_out_of_range
      And no checkout is opened

    @unit
    Scenario: A monthly limit below the amount is refused by name
      When an owner buys $25 of credits with auto top-up and a $20 monthly limit
      Then it is refused with auto_top_up_limit_out_of_range

    @unit
    Scenario: Auto top-up is refused while its flag is off
      Given the auto top-up flag is off for the organisation
      When an owner buys $25 of credits with auto top-up ticked
      Then it is refused with auto_top_up_unavailable

    @unit
    Scenario: The paid checkout records the agreement with the card and the wording shown
      When the checkout with auto top-up ticked is paid with a Visa ending 4242
      Then an agreement is on with who ticked it, when, the amount, threshold and limit
      And it records the card's last four digits and the exact terms shown

    @unit
    Scenario: A replayed checkout records the agreement once
      When the same paid checkout is delivered twice
      Then there is one agreement

    @unit
    Scenario: A new agreement ends the one before
      Given an agreement that is on
      When another purchase with auto top-up ticked is paid
      Then the earlier agreement ends as replaced and the new one is on

  Rule: Only billable spend that leaves the balance under the threshold charges

    @unit
    Scenario: Spend that takes the balance under the threshold charges the amount once
      Given auto top-up is on for $25 below $5
      When billable spend leaves the balance at $4.20
      Then one invoice for $25 plus tax is paid off-session with the saved card

    @unit
    Scenario: Spend that leaves the balance above the threshold charges nothing
      Given auto top-up is on for $25 below $5
      When billable spend leaves the balance at $12.00
      Then nothing is charged

    @unit
    Scenario: Two checks at once charge once
      Given auto top-up is on for $25 below $5 and the balance is $4.20
      When two checks run at the same time
      Then exactly one invoice is charged

    @unit
    Scenario: A top-up still waiting to be recorded starts no second charge
      Given a paid top-up whose purchase is not recorded yet
      When another check runs
      Then nothing is charged

    @unit
    Scenario: A top-up that would pass the monthly limit is not charged and mailed once
      Given auto top-up is on for $25 with a $50 monthly limit and $50 charged this month
      When two checks find the balance under the threshold
      Then nothing is charged
      And the admins get one "monthly limit reached" email

    @unit
    Scenario: A sixth top-up in one day is not charged
      Given five auto top-ups were charged today
      When a check finds the balance under the threshold
      Then nothing is charged and ops are told

    @unit
    Scenario: Nothing is charged while the flag is off
      Given auto top-up is on and the auto top-up flag is off
      When a check finds the balance under the threshold
      Then nothing is charged

    @unit
    Scenario: Only credit-paid spend queues a check
      When gateway confirms spend of each request type
      Then a Strict check and a LangWatch model call queue a check for the organisation
      And Instant Evals spend queues none

    @unit
    Scenario: An expired purchase charges nothing on its own
      Given auto top-up is on and a purchase expired, leaving the balance under the threshold
      When no billable spend is recorded
      Then nothing is charged

  Rule: The charge collects tax and the credit lands on the existing path

    @integration
    Scenario: A top-up invoice adds tax on top and grants the pre-tax amount
      Given a customer in the Netherlands with a saved card on paymentsim
      When a $25 auto top-up is charged
      Then the invoice is $25.00 plus $5.25 tax and is paid
      And a $25 purchase is recorded, labelled as an auto top-up

    @unit
    Scenario: The paid answer and invoice.paid record one purchase
      When a top-up is paid and its invoice.paid arrives twice
      Then one purchase is recorded and the in-flight claim is released

  Rule: A failed charge is never retried

    @unit
    Scenario: A declined top-up turns auto top-up off
      Given auto top-up is on
      When the top-up is declined for insufficient funds
      Then its invoice is voided and auto top-up is off as declined
      And the card is detached, the admins get one email and ops are told

    @unit
    Scenario: A bank asking for the cardholder pauses auto top-up with a pay link
      Given auto top-up is on
      When the top-up needs authentication
      Then auto top-up is paused and the admins get one email with the invoice's pay link

    @unit
    Scenario: A paused top-up paid on its page turns auto top-up back on
      Given auto top-up is paused waiting on an invoice
      When that invoice is paid on its page
      Then the purchase is recorded and auto top-up is on again

    @unit
    Scenario: A paused top-up unpaid for 7 days is voided and turned off
      Given auto top-up has been paused on an invoice for 7 days
      When the sweep runs
      Then the invoice is voided and auto top-up is off

    @unit
    Scenario: No answer from Stripe is driven again with the same keys
      Given a top-up whose charge got no answer
      When the next check runs
      Then the same attempt is charged again with the same idempotency keys
      And no second attempt is made

    @unit
    Scenario: A dispute of an auto top-up turns it off
      Given an auto top-up purchase
      When its payment is charged back
      Then auto top-up is off as disputed

  Rule: Turning it off

    @unit
    Scenario: Turning auto top-up off needs subscription:manage
      Given a member who may view the organisation but not manage its subscription
      When they turn auto top-up off
      Then the call is refused with permission_denied before anything runs

    @unit
    Scenario: An owner turns auto top-up off
      Given auto top-up is paused waiting on an invoice
      When an owner turns it off
      Then it is off, the waiting invoice is voided and the card is detached

    @unit
    Scenario: The Credits box shows the auto top-up and its state
      Given auto top-up is on for $25 below $5 with a $100 limit and $25 charged this month
      When the Credits box is read
      Then it shows auto top-up on with the card, the threshold, the limit and $25 charged this month
      And the auto top-up purchase is labelled "Auto top-up" in the history

    @unit
    Scenario: The Credits box counts this month's top-ups of the agreement now on
      Given an agreement that charged $25 this month was turned off
      And auto top-up was turned on again with a new agreement
      When the Credits box is read
      Then it shows $0 charged this month and the limit not reached, as the charges count it

    @unit
    Scenario: The Credits box shows a paused auto top-up with its pay link
      Given auto top-up is paused waiting on an invoice
      When the Credits box renders
      Then a banner asks to confirm the payment with the invoice's link

  Rule: The credits ran out email tells the truth about auto top-up

    @unit
    Scenario: The credits ran out email says auto top-up could not add credits when it is on
      Given auto top-up is on or paused for an organisation
      When its credits run out
      Then the credits ran out email says auto top-up is on but could not add credits this time
      And it never says nothing is charged until credits are added
