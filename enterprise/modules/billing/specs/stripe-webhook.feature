Feature: Stripe webhook handling grants and removes plans correctly

  Stripe events are the only signal that an organization's plan changed. The
  webhook handler must grant, keep, or remove a plan exactly once per event,
  survive Stripe's at-least-once redelivery, and never let a side effect's
  failure stop the plan change or make Stripe retry forever.

  # billing-webhook.service.ts, billing-subscription-lifecycle.service.ts,
  # billing-checkout-completion.service.ts, subscription-item-calculator.service.ts,
  # best-effort.service.ts, api-billing-webhook.composition.ts

  @unit
  Scenario: A checkout completion grants the plan the customer paid for
    Given an organization that started a checkout for the Pro plan
    When Stripe reports the checkout as completed
    Then the organization is on the Pro plan and its pending invites are approved

  @unit
  Scenario: A Stripe event naming a subscription we do not know is ignored, not failed
    Given a Stripe event naming a subscription this installation has no record of
    When the webhook handles it
    Then no plan changes and the event is acknowledged rather than retried forever

  @unit
  Scenario: The same Stripe event delivered twice changes the plan once
    Given a subscription-updated event that has already been handled
    When Stripe redelivers the identical event
    Then the subscription is not re-applied and no second notification is sent

  @unit
  Scenario: A failed invoice payment does not immediately remove the plan
    Given an organization on a paid plan
    When Stripe reports an invoice payment failure
    Then the organization keeps its plan and is warned about the failed payment

  @unit
  Scenario: A deleted subscription returns the organization to the free plan
    Given an organization on a paid plan
    When Stripe reports the subscription as deleted
    Then the organization is on the free plan and its paid limits no longer apply

  @unit
  Scenario: A best-effort side effect that throws does not abandon the webhook
    Given a checkout completion whose analytics reporting fails
    When the webhook handles the event
    Then the plan is still granted and the failure is logged, not surfaced to Stripe

  @unit
  Scenario: A checkout whose follow-up fails still grants the plan and is redelivered
    Given a paid checkout whose chosen currency or pending invites cannot be recorded
    When the webhook handles the checkout
    Then the organization is on the paid plan and its trials are cancelled
    And the delivery fails so Stripe redelivers it, and the redelivery records what was missed

  @unit
  Scenario: A subscription update recalculates the quantity for every priced item
    Given a subscription carrying seat and usage prices
    When Stripe reports the subscription as updated
    Then each item's quantity matches what the calculator derives for its price

  @unit
  Scenario: An older subscription update cannot overwrite newer seat quantities
    Given a subscription whose newer seat quantities are already applied
    When an older Stripe update for that subscription arrives
    Then the subscription keeps the current quantities from Stripe

  @unit
  Scenario: An older active update cannot reactivate a cancelled subscription
    Given a subscription Stripe has cancelled and whose deletion has been applied
    When an older active update for that subscription arrives
    Then the subscription stays cancelled and no activation is announced

  @unit
  Scenario: A provider read failure retries the subscription update
    Given a delivery for a known subscription whose current state cannot be read from Stripe
    When the webhook handles the update
    Then nothing is written from the event snapshot and the delivery fails for retry

  @unit
  Scenario: A licence checkout links what the issued tier unlocks
    Given a licence checkout for a tier sold on the self-serve ladder
    When the licence purchase is handled
    Then the licence mail carries a self-serve unlocked-features link

  @unit
  Scenario: A licence checkout for a negotiated tier names the account team
    Given a licence checkout for a tier resolved as account-managed
    When the licence purchase is handled
    Then the licence mail names the account team and links no plan page

  @unit
  Scenario: A licence checkout with no catalogue composed sends without the link
    Given a licence checkout on a deployment that composed no catalogue resolver
    When the licence purchase is handled
    Then the licence mail sends without unlocked features

  # The door itself, and the write path behind it:
  # apps/api/src/app/api-billing-webhook.composition.ts,
  # postgres.billing-webhook-subscription.adapter.ts,
  # postgres.billing-webhook-organization.adapter.ts

  @unit
  Scenario: The Stripe webhook route is declared on a deployment that bills
    Given an installation composing its API process
    When the billing webhook is composed
    Then the callback route is declared whether or not this installation bills

  @unit
  Scenario: A deployment that bills composes the real subscription services
    Given an installation configured with a payment provider and a signing secret
    When the billing application is composed
    Then connected renewals and seat changes are answered by the composed services
    And a delivery signed with that secret is acknowledged

  @unit
  Scenario: A deployment with no Stripe composed answers the callback with 404
    Given an installation that bills through nobody
    When a delivery arrives at the callback
    Then it is answered as not found and no billing service is composed

  @unit
  Scenario: A delivery with no signature is refused before anything is parsed
    Given an installation configured with a payment provider
    When a delivery arrives carrying no signature
    Then it is refused in the words the provider's delivery log shows an operator

  @unit
  Scenario: The webhook resolves a Stripe customer to one organization, and to none where there is none
    Given a Stripe customer this installation has an organization for
    When the webhook resolves it
    Then it answers that organization alone, and answers nothing for a customer it does not know

  @unit
  Scenario: A checkout in a chosen currency writes that currency onto the organization
    Given a checkout completed in a currency the customer chose
    When the webhook records it
    Then only that organization's invoicing currency changes

  @unit
  Scenario: A paid subscription asks organization to retire the trial licence
    Given an organization holding a trial licence
    When a paid subscription activates
    Then billing asks licensing to remove that organization's licence and nothing else
    And organization clears the key and both dates derived from it together

  @unit
  Scenario: A paid subscription asks licensing whether the organization still holds a trial licence
    Given a subscription activating for an organization
    When the webhook reads the activated row
    Then it asks licensing whether that organization still holds a licence
    And it removes nothing when licensing reports none

  @unit
  Scenario: A subscription row Stripe names that is gone is not a failed delivery
    Given a Stripe delivery naming a subscription row that has been deleted
    When the webhook writes to it
    Then nothing changes and the delivery is acknowledged rather than retried forever

  @unit
  Scenario: A database failure makes Stripe retry rather than acknowledging a plan change that never landed
    Given a database that cannot be reached
    When the webhook writes a plan change
    Then the failure is raised so the delivery is retried

  @unit
  Scenario: The webhook's unrenamed subscription writes reach the repository unchanged
    Given a webhook activating, updating quantities, cancelling, linking or recording a payment failure
    When it writes through the subscription port
    Then each call reaches the repository with exactly what it was given

  @unit
  Scenario: A signed delivery is acknowledged
    Given a hosted deployment with Stripe and its webhook signing secret
    When a delivery signed with that secret arrives
    Then the delivery is acknowledged

  @unit
  Scenario: A Stripe delivery verifies alike over the provider and its memory twin
    Given the Stripe delivery channel over the provider and over its memory twin, each holding a signing secret
    When a delivery signed with that secret, one signed with another secret and one where no secret is held arrive
    Then each tier answers the first with its event and refuses the other two

  # Moving a legacy tiered organization to Growth seats activates the new subscription and must
  # cancel the old one. Every message that shows the Growth subscription active stops the old
  # plan, so the order Stripe delivers them in cannot leave the organization paying for both.

  @unit @regression
  Scenario: An upgrade's checkout, subscription-active and payment messages arrive together in any order and the old plan stops
    Given an organization on a tiered plan that pays for Growth seats
    When Stripe's checkout-completed, subscription-active and payment-succeeded messages arrive at the same moment, in each of the six orders
    Then the old tiered subscription is cancelled at Stripe once, with proration, and in our records
    And the organization is moved to seat pricing
    And the Growth subscription is active

  @unit @regression
  Scenario: An organization already billed for both plans is healed by its next Growth payment
    Given an organization whose Growth seat subscription is active
    And whose old tiered subscription is still active
    When its next Growth invoice is paid
    Then the old tiered subscription is cancelled at Stripe and in our records
    And the organization is moved to seat pricing

  @unit @regression
  Scenario: Stripe refusing to cancel the old plan fails the delivery so Stripe sends it again
    Given an organization upgrading from a tiered plan to Growth seats
    And Stripe refuses to cancel the old tiered subscription the first time
    When the payment-succeeded message is handled and then redelivered
    Then the first delivery fails and the old plan stays active in our records
    And the redelivery cancels it at Stripe once and in our records
    And the Growth subscription is announced as started once

  @unit @regression
  Scenario: A checkout whose old plan Stripe refuses to cancel still records the rest of the checkout
    Given an organization upgrading from a tiered plan to Growth seats with members waiting on the payment
    And Stripe refuses to cancel the old tiered subscription
    When the checkout-completed message is handled
    Then the waiting members are let in and the Growth subscription is announced as started
    And the delivery fails so Stripe sends it again

  @unit @regression
  Scenario: A cancel Stripe refuses because a parallel delivery already ended the old plan counts as done
    Given an organization whose Growth seat subscription is active and whose old tiered subscription is live
    And another delivery ends the old plan at Stripe just before this one asks
    When its Growth invoice is paid
    Then the delivery succeeds and the old plan is cancelled in our records

  @unit @regression
  Scenario: An old plan Stripe already ended is not cancelled at Stripe again
    Given an organization whose Growth seat subscription is active
    And whose old tiered subscription is ended at Stripe but still live in our records
    When its next Growth invoice is paid
    Then Stripe is not asked to cancel it
    And it is cancelled in our records

  @unit @regression
  Scenario: A Growth renewal on seat pricing with no old plan left changes nothing
    Given an organization on seat pricing whose Growth seat subscription is active and that holds no other live subscription
    When its next Growth invoice is paid
    Then nothing is cancelled and the pricing model is not recorded again

  @unit @regression
  Scenario: An organization left on tiered pricing with no old plan is moved to seat pricing by its next Growth payment
    Given an organization still on tiered pricing whose Growth seat subscription is active
    And whose old tiered subscription has already ended
    When its next Growth invoice is paid
    Then the organization is moved to seat pricing and nothing is cancelled

  @unit @regression
  Scenario: A checkout whose pricing-model change is refused still records the rest of the checkout and is retried
    Given an organization upgrading from a tiered plan to Growth seats with members waiting on the payment
    And recording the move to seat pricing fails the first time
    When the checkout-completed message is handled and then redelivered
    Then the first delivery lets the waiting members in, announces the start and fails so Stripe sends it again
    And the redelivery moves the organization to seat pricing and cancels the old plan once

  @unit @regression
  Scenario: An old plan our records cancelled but Stripe still bills is cancelled at Stripe by the next Growth payment
    Given an organization on seat pricing whose Growth seat subscription is active
    And whose old tiered subscription is cancelled in our records but still active at Stripe
    When its next Growth invoice is paid
    Then the old tiered subscription is cancelled at Stripe once, with proration

  @unit @regression
  Scenario: An old plan Stripe no longer holds does not block the Growth payment
    Given an organization whose Growth seat subscription is active
    And whose old tiered subscription Stripe no longer holds
    When its next Growth invoice is paid
    Then the delivery succeeds and the old plan is cancelled in our records

  @unit @regression
  Scenario: A Stripe failure on an old plan our records already cancelled does not fail the Growth payment
    Given an organization whose Growth seat subscription is active
    And whose old tiered subscription our records already cancelled
    When its next Growth invoice is paid while Stripe fails to answer for the old plan
    Then the delivery succeeds
    And the old plan is checked at Stripe again on the next Growth invoice

  @unit @regression
  Scenario: A subscription-active message on its own stops the old plan
    Given an organization on a tiered plan whose Growth seat subscription is awaiting payment
    When only the message that the Growth subscription became active arrives
    Then the old plan is cancelled once at Stripe and in our records

  # Receipt and hand-off (enterprise/modules/billing/adrs/003-stripe-webhook-handoff.md):
  # billing-stripe-webhook-receipt.service.ts, stripe-webhook.pipeline.ts,
  # license-purchase.service.ts, billing-license-webhook.service.ts

  @unit
  Scenario: A signed delivery is answered once it is queued, and handled by the worker afterwards
    Given a hosted deployment with Stripe and its webhook signing secret
    When a delivery signed with that secret arrives
    Then it is acknowledged as soon as the event is queued on the billing pipeline
    And the event is handled only when the queued command runs

  @unit
  Scenario: A queued Stripe event whose handling fails is retried by the queue
    Given a queued Stripe event whose handler reports a failure
    When the queued command runs
    Then the command fails so the queue runs it again

  @unit
  Scenario: Unrelated Stripe events are retried independently
    Given queued events for different subscriptions or events without a subscription
    When one keeps failing
    Then the other groups are not held up

  @unit @regression
  Scenario: Concurrent lifecycle deliveries for one Stripe subscription are serialized
    Given subscription updates, deletion, checkout completion and invoice deliveries for one subscription
    When their commands are queued
    Then they share a queue group so a cancellation cannot race a stale active write
    And every event retains its own identity

  @unit
  Scenario: A delivery that cannot be queued makes Stripe send it again
    Given a hosted deployment whose billing pipeline refuses the event
    When a signed delivery arrives
    Then it is answered with a server error so Stripe retries it

  @unit
  Scenario: An event from the other Stripe mode is refused
    Given a deployment whose Stripe key is a live key
    When a correctly signed test-mode event arrives
    Then it is refused as a bad request and nothing is queued

  @unit
  Scenario: A refused delivery logs a warning, not an error
    Given a delivery with no signature, and one whose signature does not match
    When each is refused
    Then each refusal is logged at warn level, and none at error level

  @unit
  Scenario: The callback answers only at the address the provider's dashboard holds
    Given the provider callback declaration
    When a delivery arrives at the /api/v1 address
    Then it is not found, and the callback publishes no /api/v1 twin

  @unit
  Scenario: A licence checkout delivered twice mints and mails one licence
    Given a paid licence checkout
    When its completion is handled twice
    Then one licence is signed, recorded and mailed

  @unit
  Scenario: A licence checkout whose claim write fails once still yields one licence
    Given a paid licence checkout whose signed licence cannot be kept on the first attempt
    When the purchase is handled again
    Then one licence is recorded and mailed

  @unit
  Scenario: A licence checkout whose mail fails after recording mails the same licence on retry
    Given a paid licence checkout whose licence is recorded but whose mail fails once
    When the purchase is handled again
    Then the same licence is mailed and the registry holds it once

  @unit
  Scenario: An unpaid licence checkout mints nothing until its payment succeeds
    Given a licence checkout completed with its payment still pending
    When the completion is handled, and later the payment succeeds
    Then no licence is minted at completion, and one is minted when the payment succeeds

  @unit
  Scenario: A licence checkout that needed no payment mints nothing and warns
    Given a licence checkout completed with nothing to pay
    When the completion is handled
    Then no licence is minted, and a warning names the checkout so it can be issued by hand

  @unit
  Scenario: A Stripe event that runs out of retries blocks only its own group
    Given the registered Stripe event command
    When an event's handling keeps failing until its retries run out
    Then the event's job stays in its blocked group for an operator, and is never dead-lettered
    And other subscription and independent event groups can still progress
