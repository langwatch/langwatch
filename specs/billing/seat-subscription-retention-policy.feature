Feature: Seat subscription provisions an organization retention policy

  When an organization starts paying — via a Growth Seat subscription or by
  activating a self-hosted license — the platform records its data-retention
  entitlement as explicit organization-scoped policies. Cancellation leaves
  the policies in place until the paid-retention feature is released.

  # Retention is default-on (ADR-021): with no override anywhere in a project's
  # scope cascade, every category resolves to the platform default window
  # (49 days / 7 weeks). A paid Growth Seat subscription stamps the 90 days
  # Growth includes, stored as 91, as an explicit organization-scoped override
  # for every category that has none (traces, scenarios, experiments: evaluation
  # runs live under traces, simulation runs under scenarios). A buyer's pick at
  # upgrade is used instead: retention-at-upgrade.feature. Only the start of a
  # subscription provisions; an existing customer's rules stay as they are.
  # A self-hosted license keeps the platform default. Provisioning is idempotent (one
  # override per scope + category) and data-retention applies it from billing's
  # subscription_started fact (round 37 D4): a retention failure is retried on
  # data-retention's side and can never fail the Stripe webhook or leave the
  # subscription stuck PENDING.

  Background:
    Given an organization with no retention override

  @unit
  Scenario: A first paid Growth Seat activation provisions the organization policies
    Given a pending Growth Seat subscription for the organization
    When the subscription is activated by a successful payment
    Then an organization-scoped retention policy of 91 days is set for every category
    And that holds for monthly and annual Growth, in euros and in dollars

  @unit
  Scenario: A payment without a pick keeps every rule the organization already has
    Given the organization keeps traces for 49 days, scenarios for 63 days and experiments forever
    When a Growth Seat subscription without a retention pick is activated
    Then all three rules stay as they are

  @unit
  Scenario: A rule saved while Growth starts is kept
    Given an organization without retention rules
    When it saves traces at 63 days while its Growth subscription is being activated
    Then traces stay at 63 days, unless the retention picked at checkout is longer

  @integration
  Scenario: Paying for Growth without a retention pick keeps data for 91 days
    Given an organization on Free opens a Growth checkout that carries no retention
    When the checkout is paid
    Then every retention category of the organization is set to 91 days

  @integration
  Scenario: Paying for Growth with a retention Growth does not offer keeps data for 91 days
    Given a pending Growth subscription that carries a retention of 40 days
    When its checkout is paid
    Then every retention category of the organization is set to 91 days

  @integration
  Scenario: A Growth checkout paid after an abandoned one keeps data for 91 days
    Given an organization opens a Growth checkout and leaves it unpaid
    When it opens a second Growth checkout and pays that one
    Then every retention category of the organization is set to 91 days

  @integration
  Scenario: A retention set before paying for Growth is kept
    Given an organization whose own traces retention is 63 days
    When it pays for Growth without a retention pick
    Then traces stay at 63 days
    And the categories that had no rule are set to 91 days

  @integration
  Scenario: An existing Growth organization keeps its retention on later billing messages
    Given a Growth organization with two categories at 49 days and one without a rule
    When its seats change, its subscription renews and Stripe sends every message again
    Then the two categories stay at 49 days and the third still has no rule

  @integration
  Scenario: Paying for another plan sets no retention
    Given an organization with a pending Launch subscription
    When its checkout is paid
    Then the plan is active and the organization has no retention rule

  # Rewrites of stored rows can be held by the operator (retention-rewrite-hold.feature).
  @integration
  Scenario: A held rewrite of stored data never delays the new retention
    Given rewrites of stored retention are held
    When a Free organization with a project pays for Growth
    Then the plan is active and every retention category is set to 91 days
    And no stored data is recorded as rewritten while the hold stands

  @unit
  Scenario: The start of a Growth subscription is told in whatever order Stripe's messages arrive
    Given a pending Growth subscription
    When the checkout, subscription-active and payment messages arrive together in any order
    Then the start is recorded
    And a renewal, a seat change or a repeated message records no start

  @unit
  Scenario: The start of a Growth subscription is told even when its trial licence cannot be cleared
    Given a pending Growth subscription and a licence read that fails
    When the subscription becomes active
    Then the start is still recorded

  @unit
  Scenario: A start that cannot be recorded at first is sent again
    Given the event store refuses the started fact twice
    When a subscription becomes active
    Then the started fact is recorded once, at the third attempt

  @unit
  Scenario: A renewal does not re-provision the policy
    Given an already-active Growth Seat subscription for the organization
    When a renewal payment succeeds
    Then no retention policy is provisioned

  @unit
  Scenario: A non-seat plan does not provision a policy
    Given a pending non-seat paid subscription for the organization
    When the subscription is activated by a successful payment
    Then no retention policy is provisioned

  @unit
  Scenario: A retention failure never fails the billing webhook
    Given a pending Growth Seat subscription for the organization
    And provisioning the retention policy will fail
    When the subscription is activated by a successful payment
    Then the activation still completes and the confirmation notification is sent

  # Retention is stamped on every stored row when it is written, so a longer
  # policy alone would still expire what the organization already holds. The
  # activation records a retention_extended fact; one command per project and
  # category then raises the stored rows to the project's resolved retention
  # and records retention_applied. Raising is non-destructive, so it runs
  # without asking; a row already kept longer, or kept forever, is never
  # shortened.

  @unit
  Scenario: Upgrading extends retention of stored traces
    Given a Free organization whose two projects hold traces stamped for 14 days
    When a Growth Seat subscription that keeps traces for 90 days is activated
    Then a retention extended fact is recorded for the organization
    And every project's stored data is raised to its resolved retention, one applied fact per project and category

  @integration
  Scenario: Upgrading re-stamps stored rows to the longer retention
    Given a project whose stored spans are stamped to expire after 14 days
    When a Growth Seat subscription that keeps traces for 90 days is activated
    Then those stored spans are stamped to expire after 90 days

  @integration
  Scenario: Upgrading never shortens stored rows kept longer
    Given a project with stored spans stamped for 365 days and spans kept forever
    When a Growth Seat subscription that keeps traces for 90 days is activated
    Then the spans stamped for 365 days keep 365 days and the spans kept forever stay kept forever

  @unit
  Scenario: A failed re-stamp of stored data is retried and never fails the upgrade
    Given re-stamping a project's stored traces fails the first time
    When a Growth Seat subscription is activated
    Then the organization policies are still provisioned
    And the re-stamp is retried until the applied fact is recorded once

  @unit
  Scenario: A redelivered activation records the extension once
    Given a Growth Seat activation that was already applied to stored data
    When the same activation fact is delivered again
    Then no second retention extended fact is recorded

  # Activating a self-hosted license is the second paid entry point and
  # provisions the same organization-scoped policies — but create-if-absent
  # only: a category that already has an organization-level override is never
  # overridden, so a manually-tuned window survives license activation.

  @unit
  Scenario: Activating a valid license provisions the missing organization policies
    Given a valid license is activated for the organization
    When the license is successfully stored
    Then an organization-scoped retention policy is created for every category that has none

  @unit
  Scenario: License activation never overrides an existing organization policy
    Given the organization already has an organization-level traces retention policy
    When a valid license is successfully activated
    Then the existing traces policy is left untouched
    And policies are created only for the categories that have none

  @unit
  Scenario: An invalid license provisions no retention policies
    Given an invalid or expired license is submitted
    When activation is rejected
    Then no retention policy is created

  @unit
  Scenario: A retention failure never fails license activation
    Given provisioning the retention policy will fail
    When a valid license is activated
    Then the license is still stored and activation succeeds

  # Removal-on-cancellation is deactivated until the paid-retention
  # feature is released. Cancelling currently leaves the policies in place.
  @unit
  Scenario: Cancelling a subscription leaves the retention policies in place
    Given an organization whose only active subscription is cancelled
    When the cancellation is finalized
    Then the organization-scoped retention policies are left in place

  # seat-event-subscription.service.ts, customer.service.ts,
  # currency.service.ts, stripe-customer-currency.service.ts

  @unit @unimplemented
  Scenario: Adding a member raises the billed seat count
    Given an organization billed for three seats
    When a fourth member is added
    Then Stripe is told the organization now holds four seats

  @unit @unimplemented
  Scenario: A seat sync for an organization with no subscription is a no-op
    Given an organization that has never subscribed
    When its seats are synced
    Then nothing is sent to Stripe and no error reaches the caller

  @unit @unimplemented
  Scenario: A seat sync that Stripe rejects reports a named failure
    Given an organization whose Stripe customer no longer exists
    When its seats are synced
    Then the sync fails with a handled error naming the missing customer, not an unknown error

  @unit @unimplemented
  Scenario: A customer in a euro country is created in euros
    Given a new customer whose billing country uses the euro
    When the Stripe customer is created
    Then its currency is EUR and every later price is quoted in EUR

  @unit @unimplemented
  Scenario: An existing customer's currency is never rewritten
    Given a Stripe customer already transacting in dollars
    When the organization's billing country changes to a euro country
    Then the customer keeps its dollar currency
