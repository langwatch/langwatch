Feature: Enterprise billing compatibility

  @unit
  Scenario: Resolve a portable SaaS plan
    Given Billing receives an active subscription and explicit plan overrides
    When the plan service resolves the organization's plan
    Then it returns the same plan type and limits as the legacy Billing module

  @unit
  Scenario: Report metered usage through an injected provider
    Given a Billing meter and Stripe adapter are composed
    When usage is reported for an organization and billing month
    Then the same idempotency key, event value, and failure semantics are used

  @unit
  Scenario: Keep browser pricing backend-free
    Given the Billing web package renders or formats pricing
    When its dependency graph is inspected
    Then it imports no Stripe SDK, Prisma client, server package, or application source

  @unit
  Scenario: The automation ceiling rises with each self-serve rung
    Given the self-serve ladder of Free, Launch, Accelerate and Growth
    When their automation daily dispatch ceilings are compared
    Then each rung's ceiling is strictly higher than the rung below it

  @unit
  Scenario: A billing Slack notice carries the message and none of the client's options
    Given a billing alert posted to a Slack incoming webhook
    When the webhook receives it
    Then the body holds the message's fields and no "timeout"

  @unit
  Scenario: A blank Stripe API base reads as unset and the api still boots
    Given STRIPE_API_BASE is exported blank
    When the process parses its configuration
    Then the Stripe API base is unset, so Stripe itself is reached
    And a value that is set but not a URL is still refused by name

  Rule: A billing month names one whole calendar month in UTC

    The month a usage figure is billed under is a UTC calendar month, not a
    window measured from the reader's own clock: two organizations reading the
    same minute from different time zones must be charged the same month.

    @unit
    Scenario: The billing month is the UTC calendar month the moment falls in
      Given a moment late on the last day of a month in UTC
      When the billing month is taken
      Then it names that month, and not the next one a later time zone has entered

    @unit
    Scenario: The previous billing month walks back across a year end
      Given a moment in January
      When the previous billing month is taken
      Then it names December of the year before

    @unit
    Scenario: A month is asked for as a half-open range ending at the next month
      Given a billing month
      When its date range is taken
      Then it starts at the first instant of that month and ends at the first instant of the next
      And a December range ends in January of the following year

  Rule: An organization is not alerted twice inside its cooldown

    The database's own window is authoritative. This is the near-term damper in
    front of it, so a burst of usage inside one minute produces one alert.

    @unit
    Scenario: A key taken once is refused until its cooldown has run
      Given an alert cooldown of a fixed length
      When the same organization's key is claimed twice inside that length
      Then the second claim is refused

    @unit
    Scenario: The cooldown ends the instant it expires, not a moment before
      Given an organization's key claimed at a known moment
      When the cooldown length has elapsed exactly
      Then the key is free again

    @unit
    Scenario: Clearing a cooldown lets the next alert through immediately
      Given an organization's key inside its cooldown
      When the cooldown is cleared
      Then the next claim succeeds

  @unit
  Scenario: Billing answers a Cloud organization's active subscription plan
    Given LangWatch Cloud and an organization with an active paid subscription
    When entitlement asks billing for the organization's subscription plan
    Then the subscription's plan answers
    And an operator impersonating a customer gets the adding limitations lifted

  @unit
  Scenario: LangWatch Cloud detects the currency a reader's prices are shown in
    Given LangWatch Cloud and a request that names no country
    When the plans page asks which currency to show
    Then billing answers the default currency with no country

  @unit
  Scenario: The billed currency is the one Stripe holds the customer to
    Given an organization on a tiered or an Enterprise plan, whose name says no currency
    When a member who may view the organization asks what it is billed in
    Then billing answers euros or dollars, as Stripe holds its customer
    And a Growth plan answers its own currency without asking Stripe

  @unit
  Scenario: No billed currency is answered when nothing fixes one
    Given an organization with no Stripe customer, a deleted one, one never invoiced, or one in a currency we do not sell in
    When a page asks what it is billed in
    Then billing answers none

  @unit
  Scenario: A failed read of the billed currency is refused, never guessed
    Given Stripe cannot be reached
    When a page asks what an Enterprise organization is billed in
    Then the request is refused with billing_provider_unavailable

  @unit
  Scenario: PII can be charged on a bill that carries its price, or on credits
    Given an organization whose subscription carries the PII price
    When data-privacy asks whether PII use can be charged
    Then billing answers that it can
    And unspent credits answer the same, only where credits are released

  @unit
  Scenario: PII cannot be charged on a plan without its price
    Given an organization with no usage billing, or a subscription without the PII price
    When data-privacy asks whether PII use can be charged
    Then billing answers that it cannot

  @unit
  Scenario: Credits released for the AI gateway alone never pay for PII
    Given an organization with release_model_credits on and release_strict_credits off
    When data-privacy asks whether PII use can be charged
    Then its unspent credits are not counted, as the traces' routing does not count them

  @unit
  Scenario: An unread bill is unknown, never taken as able to pay
    Given the subscription, its PII price, the credit balance or the release of credits cannot be read
    When data-privacy asks whether PII use can be charged
    Then billing answers unknown

  @unit
  Scenario: Operators hear once a day that an acceptance could not be charged
    Given an admin accepted the PII price on a plan that cannot be charged for it
    When data-privacy reports it more than once in a day, also at the same moment
    Then the plan-limit Slack channel gets one notice that day
    And a notice that was not sent is tried again, and nothing is thrown

  @unit
  Scenario: The not chargeable notice says who to contact and on which plan
    Given a plan-limit Slack channel
    When the notice is sent
    Then it names the organization and its plan
    And without that channel billing answers that nothing was sent

  @unit
  Scenario: A self-hosted deployment serves no currency detection
    Given a self-hosted deployment, where main mounted an empty currency router
    When the plans page asks which currency to show
    Then billing refuses with the handled not_found, the 404 main's missing procedure answered

  @unit
  Scenario: An impersonated back-office call with no impersonator id is refused
    Given an operator impersonating a customer, on a door that names the impersonator by address only
    When the connected-billing back office is called
    Then billing is asked as nobody and refuses with the shared not-found
    And it is never asked as the impersonated customer

  @unit
  Scenario: Someone who is not staff is answered not-found by the connected-billing door
    Given a caller who holds no platform operator permission
    When they read or write a customer's connected billing
    Then the platform door answers not-found before billing is asked
    And an anonymous caller is answered 401

  @unit
  Scenario: A view-only operator reads the billing overview but is refused on every billing write
    Given a platform operator holding ops:view and not ops:manage
    When they read a customer's connected-billing overview
    Then the overview answers
    And onboard, add commit, renew, complete renewal and mark paid out of band are each refused with permission_denied

  @unit
  Scenario: The connected-billing overview is refused outside LangWatch Cloud
    Given a deployment that is not LangWatch Cloud, such as a self-hosted install
    And a platform operator holding ops:view and ops:manage
    When they read a customer's connected-billing overview
    Then billing refuses with connected_billing_unavailable, as its writes do there
    And nothing is read or audited

  @unit
  Scenario: A Stripe customer reads alike over the provider and its memory twin
    Given the Stripe customers channel over the provider and over its memory twin
    When a customer is created, read back, deleted and read again
    Then each tier answers the created customer with no fixed currency, then answers it deleted
    And each tier answers a customer whose currency is fixed with that currency
    And each tier refuses a read of a customer it never held with resource_missing

  @unit
  Scenario: A Stripe subscription changes alike over the provider and its memory twin
    Given the Stripe subscriptions channel over the provider and over its memory twin, each holding an active subscription
    When the subscription is read, updated and cancelled, an invoice preview is asked for, and a checkout and a billing portal session are opened
    Then each tier answers the subscription in billing's own shape with its items, then answers it cancelled
    And each tier cancels a superseded subscription with proration when asked to prorate
    And each tier answers the preview and each session with a url
    And each tier answers a completed checkout session's line items with their quantities
    And each tier refuses a read of a subscription it never held with resource_missing
    And each tier refuses the line items of a checkout session it never held with resource_missing

  @unit
  Scenario: Billing's subscription shapes reach Stripe as the same requests
    Given the Stripe subscriptions channel over the provider
    When a subscription is read, and a seat change, a billing threshold, a preview and a checkout are sent in billing's own shapes
    Then the subscription is answered with each item's price, unit amount and interval, its cancellation instant and its billing threshold
    And the change, the threshold and the preview reach Stripe as the same parameters the services sent before
    And the preview is answered from the invoice's total and amount due, however many lines it carries
    And every checkout is raised as a subscription with automatic tax, a required billing address, tax id collection, the customer's address and name updated, and adaptive pricing off
    And a completed checkout's line items are answered with their price and quantity, a line with no price answered with none

  @unit
  Scenario: A Stripe customer's invoices list alike over the provider and its memory twin
    Given the Stripe invoices channel over the provider and over its memory twin, each holding five invoices for one customer and one for another
    When the customer's invoices are listed with a limit of four
    Then each tier answers that customer's four newest invoices in billing's own shape, newest first
    And each tier answers an empty list for a customer with no invoices
    And each tier passes a refused listing through as the provider's own error
    And the provider's invoice is answered with its number, amount due, status and links, a customer held as an object answered by its id

  @unit
  Scenario: Stripe prices page alike over the provider and its memory twin
    Given the Stripe prices channel over the provider and over its memory twin, each holding three prices
    When the prices are listed two to a page, the second page starting after the first page's last price
    Then each tier answers two prices in billing's price shape and says more remain, then the third and says none remain
    And each tier maps a product held as an object to its id and a one-time price to no recurrence
    And each tier passes a refused listing through as the provider's own error

  @unit
  Scenario: Stripe usage meters record and summarise alike over the provider and its memory twin
    Given the Stripe meters channel over the provider and over its memory twin, each holding two meters and one meter's summaries for a customer
    When a meter event is recorded, the meters are listed one to a page, and a customer's summaries are read for a window
    Then each tier records the event with its name, customer, value, identifier and timestamp
    And each tier answers each meter with its event name and status, a page at a time
    And each tier answers that customer's summarised values for the window and none for another customer
    And each tier answers a second event with the same identifier as already recorded, keeping one, as Stripe refuses it by message with no code, naming that identifier
    And a refusal naming another event's identifier is raised, not taken as a repeat
    And a refusal saying this event's identifier already exists, in other words or punctuation, is still taken as a repeat
    And each tier passes a refused meter event through as the provider's own error

  @unit
  Scenario: A refusal naming the event in unknown words raises an alert and is not counted as sent
    Given Stripe refuses a meter event with a message that names its identifier but is not Stripe's known repeat answer
    When usage reporting sends the event
    Then the event is not counted as sent
    And billing logs an error naming the identifier, asking for a check before the range is sent again
    And a refusal that does not name the event raises no such alert

  # Round 37 D3 (Alex, 2026-10-08): billing records the audit fact; audit-log writes the row.
  @unit
  Scenario: A platform operator's billing command records an audit fact for audit-log
    Given a platform operator on LangWatch Cloud
    When the operator reads a connected customer's billing overview
    Then billing records an audit fact naming the operator, the action, its arguments and the organization
    And the fact carries a fresh audit id, so a redelivery writes one row

  # Round 37 D5, R40 (Alex, 2026-10-07): billing reads gateway's spend ledger and project's
  # projects through the owners' declared shares, never a copy and never their *Api.
  Rule: Billing reads gateway's spend and project's projects through declared shares

    @unit
    Scenario: Billing sums one request type's confirmed spend from gateway's shared ledger
      Given gateway's ledger holds confirmed, pending and failed spend of several request types
      When billing sums one request type's spend for an organization's projects inside a window
      Then only that request type's confirmed spend inside the window is counted, in nano-USD
      And no projects sum to zero without a read

    @unit
    Scenario: Billing's spend read binds exactly the organization's projects
      When billing sums spend for an organization's projects
      Then it reads gateway_spend at its latest version, one bound tenant per project
      And the ClickHouse tenant guard admits the statement

    @unit
    Scenario: Billing lists an organization's projects from project's shared table
      Given an organization with live, archived and governance projects
      Then its spend tenants are every live project, governance included
      And its usage warning names every project but governance ones, archived included, by name

  # Alex, 2026-10-08 (R42, round 46 D-b): billing's writes to organisation rows are facts organization
  # applies; the Stripe customer-id claim alone stays synchronous, as a named write exception.
  Rule: Billing records its writes to organisation rows as facts, and organization applies them

    @unit
    Scenario: Organization stamps the plan-limit alert from billing's fact
      Given billing sent an organization's plan-limit alert
      When organization applies billing's plan-limit-alert-sent fact
      Then the organization's sentPlanLimitAlert is the instant billing recorded
      And billing wrote no organisation row itself

    @unit
    Scenario: Organization sets the checkout currency and the pricing model from billing's facts
      When organization applies billing's currency-selected fact for EUR
      And organization applies billing's pricing-model-changed fact for SEAT_EVENT
      Then the organization's currency is EUR and its pricing model is SEAT_EVENT

    @unit
    Scenario: Organization opens a paid seat checkout's held invitations from billing's fact
      Given an organization holds payment-pending invitations for a seat checkout
      When organization applies billing's seat-checkout-paid fact for that checkout
      Then those invitations are opened and the invitations of other checkouts are not

    @unit
    Scenario: Organization cancels the held invitations of abandoned seat checkouts from billing's fact
      Given an organization holds payment-pending invitations for two abandoned checkouts
      When organization applies billing's seat-checkouts-abandoned fact naming both
      Then the invitations of both checkouts are cancelled

    @unit
    Scenario: A checkout that answers no hosted page is reported to the customer
      Given the provider answers a checkout request without a hosted page address
      When the customer chooses Upgrade now
      Then the customer is told the upgrade could not start and is not left on a silent page

    @unit
    Scenario: A redelivered billing fact leaves the organisation as one delivery did
      Given organization applied each of billing's organisation-row facts once
      When every fact is delivered again
      Then the organisation's columns and invitations are unchanged by the second delivery

    @unit
    Scenario: A plan-limit alert inside the apply window is not sent twice
      Given billing sent an organization's plan-limit alert and recorded the fact
      And organization has not applied the fact yet
      When the organization reaches its plan limit again in the same process
      Then billing's 30-day damper refuses the second alert without reading the stamp
      # Across processes the accepted window is the seconds before organization applies the fact.

    @unit
    Scenario: A billing write whose fact cannot be recorded fails its caller
      Given billing's lifecycle senders refuse the fact
      When checkout completion selects a currency for the organization
      Then the Stripe delivery fails so Stripe delivers it again

    @unit
    Scenario: The tiered free-plan move records a pricing-model fact for each organisation it moves
      Given TIERED organisations with no subscription, more than one page of them
      When the tiered-free-to-seat-event task runs with --execute
      Then it records one pricing-model-changed fact for SEAT_EVENT per organisation, paging by cursor
      And it writes no organisation row itself

    @unit
    Scenario: The Stripe customer-id claim stays a synchronous compare-and-set
      Given two checkouts for one organization that holds no Stripe customer id
      When both claim a different customer id at once
      Then exactly one claim wins and the other reads the winner's id back
      And the claim is billing's one admitted write on organization's shared table

  # Coordinator, 2026-10-08 (C2 B, R40): billing reads memberships and people through declared shares.
  Rule: Billing reads organisations, memberships and people through declared shares

    @unit
    Scenario: Billing names an organisation's administrators from the shared tables
      Given an organisation with an ADMIN and a MEMBER, and its plan-limit stamp
      When billing reads it for a usage-limit notice
      Then it answers the organisation's name, its stamp and only the ADMIN's name and address
      And an organisation that is gone answers nothing

    @unit
    Scenario: Billing's lifecycle facts carry only the organisation's active members
      Given an organisation with an active, a disabled and a deactivated member
      When billing reads its members for a subscription fact
      Then only the active member's id is carried

    @unit
    Scenario: Billing pages organisation ids and lists connected customers from organization's shared table
      Given three organisations, one of them a connected self-hosted customer
      When billing pages their ids two at a time and lists its connected customers
      Then it reads every id once, in order, and names only the connected customer

  # Coordinator, 2026-10-08 (C2 A, Round 50): organization's invite door bounds the invitations, then
  # calls billing's checkout; organization holds the invitations against billing's pending subscription.
  Rule: A seat checkout with invitations goes through organization's invite door

    @unit
    Scenario: Organization's invite door refuses invitations above the inviter before any checkout opens
      Given an inviter who holds less than an invitation would grant
      When they upgrade with that invitation through invite.upgradeWithInvites
      Then the door refuses with grant_exceeds_caller_permissions
      And billing opens no checkout and no invitation is held

    @unit
    Scenario: Organization holds the invitations against the pending subscription billing opened
      Given an inviter within their ceiling
      When they upgrade with invitations through invite.upgradeWithInvites
      Then billing opens a seat checkout for the seats and answers its url and pending subscription
      And organization holds each invitation, payment pending, on the organisation's oldest team, against that subscription
      And billing's paid-checkout fact for that subscription opens them

    @unit
    Scenario: Billing's seat checkout answers the pending subscription it opened
      When organization asks billing for a seat checkout
      Then billing resolves the Stripe customer from the caller's address and opens the checkout
      And it answers the checkout url and the pending subscription's id

    @unit
    Scenario: A seat checkout is refused while a linked plan it would not replace is live
      Given the organization has an active Growth seat subscription linked to Stripe
      When a seat checkout is asked for
      Then it is refused with subscription_already_active
      And no pending subscription and no checkout are opened

    @unit
    Scenario: A seat checkout still opens beside the tiered plan it supersedes
      Given the organization has an active tiered subscription linked to Stripe
      When a seat checkout is asked for
      Then the checkout opens

    @unit
    Scenario: An abandoned seat checkout can no longer be paid
      Given the organization left a seat checkout open in another tab
      When a new seat checkout is asked for
      Then the abandoned checkout's Stripe session is expired, so it can no longer be paid
      And the new checkout still opens when Stripe refuses the expiry

  # An Ops edit can activate a PENDING Growth row while the customer pays a checkout.
  Rule: A paid seat checkout leaves the organization one active subscription

    @unit
    Scenario: A paid checkout lands on the active row an operator made
      Given an operator activated an older PENDING Growth row in Ops
      And the customer opened a new seat checkout and paid it
      When the checkout completion arrives
      Then the operator's row carries the Stripe subscription, the checkout's plan and seats
      And the checkout's own row is cancelled
      And the organization holds exactly one active subscription
      And the invitations held against the checkout's row are opened

    @unit @integration
    Scenario: A paid checkout is never moved onto an operator's custom-limit plan
      Given an operator's active row with no Stripe subscription carries a limit beyond seats
      And a seat checkout opened before that limit was set is paid
      When the checkout completion arrives
      Then the operator's row keeps its plan, seats and limits
      And the move onto it is neither made nor audited, and ops are told to settle the two rows

    @integration
    Scenario: A paid checkout links the only subscription an operator added
      Given an operator added the organization's only subscription in Ops, with no Stripe subscription
      And a seat change on it went to checkout
      When the customer pays the checkout
      Then that row carries the Stripe subscription and the checkout's plan and seats
      And the checkout's own row is cancelled
      And the organization holds exactly one active subscription
      And the move onto the operator's row is audited

    @unit
    Scenario: A paid checkout on the row an operator activated starts the plan
      Given an operator activated the checkout's own PENDING Growth row in Ops
      When the checkout completion arrives
      Then that row carries the Stripe subscription and is the one active subscription
      And the organization moves to seat pricing as any first seat checkout does

    @unit
    Scenario: Two paid seat checkouts keep one plan
      Given the organization already holds an active Growth seat plan linked to Stripe
      When a second seat checkout is paid, from a session opened before the first was paid
      Then the second checkout's Stripe subscription is cancelled and its paid invoice refunded
      And its row is cancelled, so the organization holds exactly one active subscription
      And ops are alerted to the duplicate

    @unit @integration
    Scenario: The database refuses a second live Stripe-backed plan for an organization
      Given the organization holds an active seat plan linked to Stripe, however old
      When a second linked plan for it is activated, linked or reactivated, even at the same moment
      Then the write is refused with subscription_already_active and leaves the row as it was
      And a seat plan still goes live beside the tiered plan it replaces
      And duplicates that existed before the index stay outside it, so the index builds on existing data

    @unit
    Scenario: A duplicate plan the index exempts still blocks a second plan
      Given an older duplicate live plan the index exempts, beside a newer one that was cancelled
      When a new seat checkout is paid for the organization
      Then the new plan is refused, cancelled and refunded, and the older one stays the only live plan

    @unit @integration
    Scenario: Billing refuses another module's write that would start a second live plan
      Given the organization holds an active seat plan linked to Stripe beside the tiered plan it replaces
      When another module asks whether a write may create, activate, link or move in a second linked plan
      Then billing refuses with subscription_already_active naming the organization and its live plan
      And an edit to the tiered plan, to the live plan itself or to an unlinked row is allowed
      And the answer is the same off LangWatch Cloud, as the database index holds everywhere

    @unit
    Scenario: A checkout paid in a race with another is refused as a second plan
      Given two seat checkouts for the organization are paid at the same moment
      And the first one's plan went live after the second passed its check
      When the second checkout's plan is activated
      Then the activation is refused with subscription_already_active
      And the second checkout's Stripe subscription is cancelled and its paid invoice refunded
      And ops are alerted to the duplicate and nothing starts for it

    @unit @integration
    Scenario: Two checkouts paid onto an operator's row keep the first one's plan
      Given an operator's active row with no Stripe subscription
      And two seat checkouts are paid at the same moment, both read before either landed
      When both are moved onto the operator's row
      Then the first links the row and its plan and seats stay on it
      And the second is refused with subscription_already_active and goes the way of a second paid plan
      And its Stripe subscription is cancelled and ops are alerted

    @unit
    Scenario: A redelivered checkout completion changes nothing more
      Given a checkout completion already landed on the operator's row
      When Stripe delivers it again
      Then the organization still holds exactly one active subscription

    @unit
    Scenario: The invite checkout is organization's procedure
      Then invite.upgradeWithInvites is declared by organization with organization:manage
      And billing declares no subscription.upgradeWithInvites

  Rule: The usage-billing catch-up runs as an upgrade step

    @integration
    Scenario: The usage-billing catch-up is a background step that waits for old writers to go
      When billing's upgrade steps are listed
      Then billing:record-usage-billing-catch-up is a background data step
      And it runs only once no older image serves

    @unit
    Scenario: The usage-billing catch-up step resumes after the last page of organizations it saved
      Given the usage-billing catch-up step saved a checkpoint after a page of organizations
      When the step runs again
      Then it records only the organizations after the saved one

    @unit
    Scenario: A dry run of the usage-billing catch-up step records nothing and saves no checkpoint
      When the usage-billing catch-up step runs as a dry run
      Then no usage-billed fact is recorded
      And no checkpoint is saved

  # prisma.subscription.repository.ts findForOrganization, findCreatedBetween: the reads the
  # staff ops functions org.billing and billing.subscriptions stand on (ADR-202).
  @integration
  Scenario: An organization's subscriptions read newest first, cancelled ones included
    Given an organization with an older cancelled subscription and a newer active one
    When its subscriptions are read for a staff investigation
    Then both are answered, the newer first

  @integration
  Scenario: Subscriptions created in a range are read across organizations
    Given two organizations with subscriptions created in October and in November
    When the subscriptions created in November are read
    Then both organizations' November subscriptions are answered and no October one

  @integration
  Scenario: Active Growth subscriptions are read across organizations
    Given organizations with active, pending and cancelled subscriptions on Growth and other plans
    When the active rows on the Growth plans are read
    Then only the active Growth ones are answered, the retired tiered plan included

  @unit
  Scenario: Every active subscription of an organization is answered
    Given an organization with an active Growth subscription and a newer active Free one
    And a cancelled and a pending subscription
    When another module asks for its active subscriptions
    Then both active ones are answered, the newer first
    And each says whether it is paused because it was not paid for 21 days
