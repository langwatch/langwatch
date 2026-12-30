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
    Scenario: The agreement keeps the exact wording its checkout showed
      Given a checkout showed auto top-up terms of an earlier version
      When it is paid after a release that changes the wording
      Then the agreement stores the wording Stripe kept for that checkout
      And without that wording no agreement is recorded and the error is logged

    @unit
    Scenario: A replayed checkout records the agreement once
      When the same paid checkout is delivered twice
      Then there is one agreement

    @unit
    Scenario: A new agreement ends the one before
      Given an agreement that is on
      When another purchase with auto top-up ticked is paid
      Then the earlier agreement ends as replaced and the new one is on

    @integration
    Scenario: A replaced agreement's waiting invoice is voided
      Given an agreement waiting on a top-up's invoice
      When another purchase with auto top-up ticked is paid
      Then the replaced agreement comes back with its waiting attempt, so its invoice is voided

    @integration
    Scenario: Two paid checkouts at once leave one agreement on
      When two purchases with auto top-up ticked are recorded at the same time
      Then exactly one agreement is on

    @unit
    Scenario: A checkout delivered after a newer one never replaces it
      Given an agreement that is on from a checkout paid at 10:00
      When a checkout with auto top-up ticked paid at 09:55 is delivered after it
      Then the 10:00 agreement stays on and the late one is recorded ended as replaced

    @unit
    Scenario: The agreement on is read first whatever its agreed time
      Given an agreement turned off that was agreed after the agreement now on
      When a check runs or the Credits box is read
      Then the agreement now on is the one used

    @unit
    Scenario: A checkout paid before a turn-off and delivered after it turns nothing on
      Given auto top-up was turned off at 10:10
      When a checkout with auto top-up ticked paid at 10:05 is delivered after that
      Then its agreement is recorded ended and nothing is charged

    @unit @integration
    Scenario: A checkout delivered after a newer one that ended turns nothing back on
      Given a checkout paid at 10:00 and a newer one paid at 11:00
      And the 11:00 agreement ended after a declined top-up
      When the 10:00 checkout is delivered late
      Then its agreement is recorded ended and nothing is charged
      And a checkout paid after that turns auto top-up on again

    @unit
    Scenario: A purchase reversed before its checkout is recorded turns nothing on
      Given Stripe already refunded the payment of a checkout with auto top-up ticked
      When the paid checkout is delivered
      Then no agreement is turned on

    @unit
    Scenario: A refund stamped while the agreement was written turns it off
      Given the paid checkout read its payment as not refunded
      When the refund is stamped before the agreement is written
      Then the agreement is turned off as refunded once it is written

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
    Scenario: A monthly limit email that could not be sent goes on a later check
      Given auto top-up reached its monthly limit and the email could not be sent
      When the next check finds the balance under the threshold
      Then the admins get the "monthly limit reached" email once

    @unit
    Scenario: A top-up paid in the next month counts in the month its credit lands
      Given auto top-up is on for $25 with a $25 monthly limit
      And a top-up started on 31 December is paid on its page on 1 January
      When a check on 1 January finds the balance under the threshold
      Then nothing is charged, because January already received $25

    @unit
    Scenario: A late paid webhook keeps the month the credit first landed in
      Given a top-up paid and recorded on 31 December
      When its invoice.paid arrives on 1 January
      Then it still counts in December and January's limit is untouched

    @unit
    Scenario: A top-up started over a week before the month and paid in it still counts
      Given auto top-up is on for $25 with a $25 monthly limit
      And a top-up started on 24 December is paid on its page on 1 January
      When a check on 1 January finds the balance under the threshold
      Then nothing is charged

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
    Scenario: Spend that debits no credit queues no check
      When gateway confirms a LangWatch model call that cost nothing and used nothing
      Then no check is queued

    @unit
    Scenario: Spend in a later five-second window queues a check of its own
      When credit-paid spend arrives in one five-second window and then in the next
      Then the first window's spend joins one check and the next window queues its own

    @unit
    Scenario: An unreadable balance charges nothing and the check is retried
      Given auto top-up is on and the balance cannot be read
      When a check runs
      Then nothing is charged and the check throws, so the queue runs it again

    @unit
    Scenario: A check that raced another top-up withdraws its claim without charging
      Given a check claimed the slot after another check's top-up landed
      When it reads the balance again and finds it above the threshold
      Then it withdraws its claim and charges nothing

    @unit
    Scenario: A claim whose second balance read failed is checked again before any charge
      Given a check claimed the slot and its second balance read failed
      And withdrawing the claim failed too
      When a later check finds the balance above the threshold
      Then the claim is withdrawn and nothing is charged

    @unit
    Scenario: A second read that finds the limit reached still sends the month's email
      Given a check claimed the slot after a racing top-up used the last of the monthly limit
      When it reads the limits again
      Then it withdraws its claim and the admins get the month's limit email

    @unit
    Scenario: A turn-off between the claim and the payment request sends nothing
      Given a check claimed the slot
      When auto top-up is turned off before the payment request is sent
      Then no payment request is sent and the claim is withdrawn

    @unit
    Scenario: A replacement between the claim and the payment request sends nothing for the old card
      Given a check claimed the slot of an agreement
      When a new agreement replaces it before the payment request is sent
      Then no payment request is sent for the replaced agreement

    @unit
    Scenario: A stale withdrawal never frees a charge already started
      Given a claim was started and its payment request sent
      When a drive that read it still claimed withdraws it
      Then the attempt stays charging and keeps the slot

    @integration
    Scenario: A withdrawal racing the start of its claim ends one way only
      Given a claimed attempt
      When a drive withdraws it while its check starts it
      Then exactly one of the two lands and neither fails

    @unit
    Scenario: A new agreement charges nothing while the one it replaced has a charge unanswered
      Given a top-up whose charge got no answer
      And a new agreement replaced the one it charged for
      When checks run
      Then nothing is charged until the unanswered top-up is paid, and ops are told once past Stripe's replay window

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

    @unit
    Scenario: A top-up settles in the month its purchase was recorded
      Given a top-up recorded at 23:59:59 UTC on the last day of a month
      When its settlement is written after midnight
      Then the top-up settles at the time its purchase was recorded

    @unit
    Scenario: A paid invoice without its payment intent records the intent Stripe holds
      Given invoice.paid for a top-up arrives without a payment intent
      When the top-up is recorded
      Then the purchase is recorded with the payment intent read from Stripe, so a refund finds it

  Rule: A failed charge is never retried

    @unit
    Scenario: A check that fails before charging is retried
      When a queued check fails before it claims an attempt
      Then the check throws, so the queue runs it again

    @unit
    Scenario: The sweep sends no payment request while the flag is off
      Given a top-up whose charge got no answer
      And the auto top-up flag is turned off
      When the sweep runs
      Then nothing is sent to Stripe until the flag is on again

    @unit
    Scenario: A charge unanswered past Stripe's replay window is never sent again
      Given a top-up whose charge got no answer for 23 hours
      When the sweep and a check run
      Then the charge is not sent again, no other top-up starts and ops are told once

    @unit
    Scenario: A decline whose turn-off failed is finished, never charged again
      Given a declined top-up whose turn-off failed
      When the sweep runs
      Then auto top-up is off as declined and the card is not charged again

    @unit
    Scenario: A late payment of an earlier top-up leaves a newer pause in place
      Given auto top-up is paused waiting on a newer top-up's invoice
      When an earlier top-up's invoice.paid arrives again
      Then auto top-up stays paused on the newer invoice

    @unit
    Scenario: A top-up already refunded when recorded turns auto top-up off
      When a paid top-up is recorded and Stripe reports it refunded
      Then auto top-up is off as refunded

    @unit
    Scenario: A reversed top-up whose turn-off failed blocks the next charge until it ends
      Given a paid top-up recorded as refunded whose turn-off failed
      When the next check runs
      Then it turns auto top-up off as refunded and charges nothing

    @unit
    Scenario: A charge answered after a turn-off voids its invoice and mails nobody
      Given auto top-up ended while a charge was running
      When the bank answers that the cardholder must confirm
      Then the invoice is voided and no pay link is mailed

    @unit
    Scenario: A top-up paid before its pause is written stays paid and on
      Given the bank answered that the cardholder must confirm a top-up
      When the invoice is paid on its page before auto top-up is paused
      Then auto top-up stays on, the invoice is not voided and no pay link is mailed

    @unit
    Scenario: A pause that failed to be written is written by the sweep
      Given the bank answered that the cardholder must confirm and the pause failed to be written
      When the sweep runs
      Then the same charge is asked again and auto top-up is paused with one pay link

    @unit
    Scenario: The sweep reaches every due agreement, however many it holds
      Given more agreements wait on the sweep than it reads at once
      When the sweep runs
      Then the paused one past the first page is voided and turned off

    @unit
    Scenario: A chargeback after a refund ends auto top-up as refunded
      Given the purchase that turned auto top-up on was refunded and the turn-off failed
      When a chargeback of the same payment is delivered
      Then auto top-up is turned off as refunded, the reason stored on the purchase

    @unit
    Scenario: Turning off after a void whose record failed reads the invoice and finishes
      Given a waiting invoice Stripe already voided, its attempt still waiting
      When an owner turns auto top-up off and Stripe refuses a second void
      Then the invoice is read as void and auto top-up turns off

    @unit
    Scenario: A redelivered refund still turns auto top-up off
      Given the first delivery of a refund failed to turn auto top-up off
      When Stripe delivers the refund again
      Then auto top-up is turned off from the stored refunded purchase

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

    @unit @integration
    Scenario: A top-up that cannot be charged as agreed turns auto top-up off without trying the card
      Given auto top-up is on and the Stripe customer owes a balance Stripe would add to the invoice
      When a top-up is due
      Then no payment is taken and the invoice is voided
      And auto top-up is off because the top-up could not be charged as agreed
      And the admins are told the card was not tried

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
    Scenario: A pause paid while the sweep expires it stays on and mails nobody
      Given auto top-up has been paused on an invoice for 7 days
      When the invoice is paid after the sweep read the pause and before it turns it off
      Then auto top-up stays on and nobody is told it was turned off

    @unit
    Scenario: A pay link email that could not be sent goes with the next sweep
      Given a top-up paused for the cardholder whose pay link email could not be sent
      When the sweep runs, twice
      Then the pay link email is sent once
      And none is sent once the invoice is paid

    @unit
    Scenario: A pause written while auto top-up was turned off has its invoice voided
      Given a turn-off read the top-up still charging
      When the bank's answer pauses it before the turn-off is written
      Then auto top-up is off and the paused top-up's invoice is voided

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
    Scenario: Turning off still detaches the card when the late-pause read fails
      Given auto top-up is on
      And the read for a pause written during the turn-off fails
      When an owner turns it off
      Then it is off and the card is detached

    @unit
    Scenario: Turning off fails while the waiting invoice cannot be voided, and can be retried
      Given auto top-up is paused waiting on an invoice
      And Stripe refuses to void the invoice
      When an owner turns it off
      Then the call fails and auto top-up stays paused
      And turning it off again once Stripe answers voids the invoice and turns it off

    @unit
    Scenario: The Credits box loads when the auto top-up read fails
      Given the auto top-up agreements cannot be read
      When the Credits box is read
      Then it shows the balance and history without the auto top-up row

    @unit
    Scenario: Auto top-up emails skip an admin whose membership is disabled
      Given two admins, one of them on a disabled membership, and a Billing member
      When an auto top-up email is sent
      Then the enabled admin and the Billing member get it once each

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
    Scenario: The Credits box reads a paused agreement and its attempt from one snapshot
      Given auto top-up is paused waiting on an invoice
      When the invoice is paid while the Credits box is read
      Then the box shows auto top-up either paused with its pay link or on, never paused without it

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

    @unit
    Scenario: A failed auto top-up read keeps the credits ran out email for the next try
      Given the auto top-up agreements cannot be read when credits run out
      When the credits ran out email is due
      Then nothing is claimed or sent, and the next refusal sends it once the read recovers
