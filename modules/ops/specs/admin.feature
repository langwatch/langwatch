Feature: Platform administration package boundary
  Platform-admin access and impersonation are explicitly composed.

  @unit
  Scenario: Admin email matching is normalized
    Given an identity that names only an email address, in mixed case with spaces or blank
    When platform-admin access checks it
    Then the address is resolved to its account before authz is asked, and a blank address is not an admin

  @unit
  Scenario: Operator gates ask the platform-operator grant
    Given authz answers ops:view and ops:manage at the platform tier per user
    When a procedure's platform permission, an instance-admin write and the operator scope are asked
    Then reads need ops:view and writes need ops:manage
    And an impersonating operator is read by the impersonator's own grant, for ops:view only
    And a caller who holds nothing is refused, or answered as no scope

  @unit
  Scenario: Instance admin answers a refused caller the hidden 404 at its door
    Given the admin routes sit behind the browser door, asked at the platform tier
    When a caller with no session, a customer, or a view-only operator on an impersonation route asks
    Then the door answers 404 not_found before the body is read
    And no application operation runs

  @unit
  Scenario: An admin cannot impersonate another admin
    Given the target account holds the platform-operator grant
    When an admin starts impersonation
    Then the service reports cannot_impersonate_admin without changing session state

  @unit
  Scenario: An operator cannot hop from one impersonation straight into another
    Given the acting session already carries an unexpired impersonation window
    When an admin starts impersonation of somebody else
    Then the service reports cannot_reimpersonate_while_impersonating
    And no target is looked up and nothing is audited

  @unit
  Scenario: A healthy target receives a bounded session window
    Given a healthy non-admin target
    When an admin starts impersonation with a reason
    Then the attempt is audited and the session window expires after one hour

  @unit
  Scenario: Blob listing reports sampled ordering honestly
    Given an operator requests a ranked blob listing
    When Redis returns a bounded sample
    Then the result reports the sample size and rankedFromSample

  @unit
  Scenario: Blob deletion refuses a live lease atomically
    Given a blob still has a live lease
    When an operator requests deletion
    Then the bytes remain and the result reports deleted as false

  @integration
  Scenario: The Ops dashboard stream starts with the current snapshot
    Given a readable current Ops snapshot
    When an authorized subscriber opens the dashboard stream
    Then the current snapshot is delivered before waiting for the next update
    And every dashboard response field remains present

  @unit
  Scenario: A manual scheduler run follows the ordinary due path
    Given an active report schedule
    When an operator requests an immediate run
    Then automation's report schedule is asked for one run rather than the target being invoked
    And the control is audited once the command is accepted

  @unit
  Scenario: Scheduler controls refuse what a report schedule cannot do
    Given a report schedule with no run in flight
    When an operator asks to clear its stuck slot
    Then the service refuses with its stable scheduler error
    And no audit entry is written for the refused control

  @unit
  Scenario: Pause and Resume name a report schedule in human words
    Given a schedule whose target type is the internal reportTrigger
    When the pause or resume confirmation is worded
    Then it opens with a capital letter and says "report schedule"

  # ADR-090: the writer runs in every serving role so dashboard freshness never
  # depends on worker health; one pod holds the lease and publishes for all.
  @unit
  Scenario: The queue-metrics writer contends for the lease in every serving role
    Given Ops is installed in an api or a worker process
    When the process starts
    Then the queue-metrics writer contends for the snapshot lease
    And stopping the process hands the lease back before the stores close

  # A tasks pass (`pnpm task upgrade` included) runs once and exits. Scanning every queue there
  # held gigabytes of heap on a busy Redis and ran the upgrade out of memory.
  @unit
  Scenario: A tasks pass never runs the queue-metrics writer
    Given Ops is installed in a tasks process
    When the process starts
    Then the queue-metrics writer never contends for the snapshot lease

  @unit
  Scenario: The daily usage report is one report for the whole install
    Given a self-hosted install carrying two organizations
    When the daily usage report is posted
    Then one daily_usage_stats report goes out under the install's minted identity
    And the answer is written down, so a refused report shows on the checkup page

  # The Ops workspace and the Back office are gated separately on purpose, and
  # the page shells that carried the two checks said so out loud: widening
  # operator access must never widen the Back office, which reads and writes
  # every tenant's rows. Both are platform-tier grants — `ops:view` reads,
  # `ops:manage` writes — so the distinction is the registry's, not a page's.

  @integration
  Scenario: An operator sees the Ops workspace
    Given a reader holding the operator view grant
    When they open a page of the Ops workspace
    Then the page opens

  @integration
  Scenario: A reader without the operator grant is refused and told which grant
    Given a reader holding no operator grant
    When they open a page of the Ops workspace
    Then they are refused and the grant they lack is named

  @integration
  Scenario: The Back office stays narrower than the workspace
    Given a reader holding the operator view grant and not the manage grant
    When they open a Back office resource
    Then they are refused even though the Ops workspace opens for them

  @unit
  Scenario: A concurrent replay start reports the stable conflict
    Given a replay lock is already held
    When an operator starts another replay
    Then replay_already_running reports the existing 409 operator message
    And the current replay status is unchanged

  @unit
  Scenario: A replay start failure keeps its stable operator error
    Given replay startup storage fails after the lock is acquired
    When an operator starts a replay
    Then replay_start_failed reports the existing 409 safe operator message
    And the original failure remains available for platform logging

  @unit
  Scenario: The Back office refuses user writes the user module does not serve
    Given an operator holding the manage grant
    When they bulk-update, delete or bulk-delete users through the Back office
    Then the write is refused with validation_error
    And no user row is written and nothing is audited

  # Alex, 2026-10-14 (ADR-092): an operator keeps reading while impersonating,
  # so Deja View stays open, and writes only when signed in as themselves.
  @unit
  Scenario: An impersonating operator keeps ops reads and loses ops writes
    Given an operator holding ops:view and ops:manage who is impersonating an account
    When they ask an ops read, an ops write, or a Back office write
    Then the read is answered by their own grant
    And every write is refused, ops_impersonated_operator_refused in the application and the hidden 404 at a door that asks ops:manage
    And the Back office is never reached by a refused write

  @unit
  Scenario: An impersonating operator can always end the impersonation
    Given an operator who is impersonating an account
    When they end the impersonation
    Then the door asks ops:view, which they still hold, and the session returns to their own

  @unit
  Scenario: An impersonating operator cannot deactivate or reactivate an account from the back office
    Given an operator holding the manage grant who is impersonating an account
    When they write a user's deactivation through the Back office
    Then the write is refused with ops_impersonated_operator_refused
    And user is never asked to deactivate or reactivate the account

  # Operators manage each other on the Operators page: an operator's account is
  # edited only once its grant has been revoked there.
  @unit
  Scenario: The Back office does not edit an operator's account
    Given an operator holding the manage grant
    And another account that holds the platform-operator grant
    When they edit, change the email of, deactivate, reactivate or delete that account through the Back office
    Then the write is refused with validation_error
    And no user row is written and nothing is audited
    And an account holding no operator grant is still edited

  # On the hosted service only staff operate, and the grant checked the staff rule against
  # the operator's address, so it stays fixed there (modules/auth/specs/account-lifecycle.feature).
  @unit
  Scenario: Where operating is not kept to staff, an operator changes their own address
    Given a self-hosted installation
    And an operator holding the manage grant
    When they change only their own email through the Back office
    Then the new address is stored through auth
    And any other edit to their own account, or an email change of another operator, is still refused
    And on the hosted service their own email change is refused too

  # An address is verified by its owner; a changed address starts unverified
  # (modules/user/specs/user.feature).
  @unit
  Scenario: The Back office does not set an address's verification
    Given an operator holding the manage grant
    When they create or update a user through the Back office with an emailVerified value
    Then the write is refused with validation_error naming emailVerified
    And no user row is written and nothing is audited

  @unit
  Scenario: The Back office creates an account only as active
    Given an operator holding the manage grant, impersonating or not
    When they create a user through the Back office with a deactivation value
    Then the write is refused with validation_error
    And no user row is written and nothing is audited

  # An organization holds one live Stripe-backed plan; billing owns the rule and Cloud admin asks it.
  @unit @integration
  Scenario: Cloud admin refuses a second live Stripe-backed plan for an organization
    Given an organization with an active seat plan linked to Stripe
    When an operator creates another linked plan for it as active, or reactivates a cancelled one
    Then billing refuses the write and it is answered with ops_subscription_already_active naming the live plan
    And nothing is written

  @unit @integration
  Scenario: The database refuses a second linked live plan the Cloud admin check missed
    Given an organization whose linked plan goes live after billing answered the check
    When the operator's second linked active plan for it reaches the database
    Then billing is asked again and the write is refused with ops_subscription_already_active naming the plan that landed
    And nothing is written

  @unit @integration
  Scenario: Cloud admin still edits an organization's live plan
    Given an organization with an active seat plan linked to Stripe and a PENDING one
    When an operator edits the active one's limits, or activates the PENDING one after cancelling the other
    Then the write is saved

  @unit @integration
  Scenario: Cloud admin edits the tiered plan while the seat plan replacing it is live
    Given an organization with an active seat plan and the active tiered plan it replaces, both linked to Stripe
    When an operator edits the tiered plan
    Then the write is saved, as billing and the database allow both live until the tiered plan is retired

  # A paid start sets what Growth includes (specs/billing/seat-subscription-retention-policy.feature).
  # A start by hand follows the same rule and only that: billing records no started fact for it,
  # so no message, notice or analytics event goes out.
  @unit @integration
  Scenario: Growth set active by hand keeps data as a paid start does
    Given an organization with a PENDING Growth subscription and no retention rule
    When an operator sets it active, or creates one as active
    Then every retention category of the organization is set to 91 days

  @integration
  Scenario: Growth set active by hand keeps the retention the organization chose
    Given an organization whose own traces retention is 63 days
    When an operator sets its Growth subscription active
    Then traces stay at 63 days
    And the categories that had no rule are set to 91 days

  @unit @integration
  Scenario: Other subscription edits by hand set no retention
    Given a live Growth subscription whose organization has no rule for one category
    When an operator edits its limits, cancels it, or sets another plan active
    Then no retention rule is added or changed

  @integration
  Scenario: Growth set active by hand sends nothing
    Given an organization with a PENDING Growth subscription
    When an operator sets it active
    Then only the longer retention is recorded for the organization
    And billing records no started subscription

  @unit
  Scenario: Growth stays inactive when its retention cannot be saved
    Given an organization with a PENDING Growth subscription and a retention write that fails
    When an operator sets it active
    Then the edit fails and the subscription stays PENDING

  @unit
  Scenario: A subscription write that hides its organization is refused
    Given an organization with a PENDING Growth subscription
    When an operator creates a subscription without a plain organization id, or moves one through a relation object
    Then the write is refused as invalid, naming the organization
    And nothing is saved and no retention is set

  @unit
  Scenario: A bulk subscription edit that names no rows is refused
    Given an organization with an active subscription and a PENDING one
    When an operator sends a bulk subscription edit without explicit ids
    Then the edit is refused as malformed, naming the ids field
    And nothing is written

  @unit
  Scenario: Starting an impersonation is recorded on the shared audit log
    Given an operator holding the view grant and a healthy target account
    When the operator starts impersonating the target
    Then one audit entry is recorded naming the operator, the impersonate action and the target
    And the entry carries the reason, the caller's address and its user agent

  @unit
  Scenario: A Back office write is audited before it is applied
    Given an operator holding the manage grant
    When they create, update, bulk-update or bulk-delete a record through the Back office
    Then an audit entry naming the intended change, one per record of a bulk write, is recorded before anything is written
    And when the audit entry cannot be recorded the write is refused and nothing is applied

  @unit
  Scenario: A Back office update records the prior values of only the fields it changes
    Given an operator holding the manage grant
    When they update a record whose prior state carries fields the update does not touch
    Then the audit entry records the prior values of the changed fields only

  # The largest file a dataset image or file cell accepts is 20 MB unless an
  # operator raises it for one organization. Customers never see or set it.

  @unit
  Scenario: An operator sets an organization's max dataset file size in the Back office
    Given an operator holding the manage grant
    When they set an organization's max dataset file size to 100 MB through the Back office
    Then the organization stores 100 MB and the change is audited before it is written
    And clearing the field stores no limit, so the organization is back on the default

  @unit
  Scenario: The Back office refuses a max dataset file size outside the allowed range
    Given an operator holding the manage grant
    When they write a max dataset file size below 20 MB, above 1024 MB, or one that is not a whole number
    Then the write is refused with validation_error naming the field and the allowed range
    And no organization row is written and nothing is audited

  @integration
  Scenario: The max dataset file size an operator sets reaches the organization's stored row
    Given an organization stored with no max dataset file size
    When an operator sets it to 100 MB through the Back office
    Then the organization's row holds 100 MB and the Back office reads it back
    And an out-of-range value is refused and leaves the row as it was

  @integration
  Scenario: The organization drawer offers the max dataset file size
    Given an operator has opened an organization in the Back office
    When they enter a max dataset file size of 100 MB and save
    Then the organization is updated with 100 MB
    And clearing a stored value saves no limit

  @integration
  Scenario: The organization drawer refuses a max dataset file size outside the allowed range
    Given an operator has opened an organization in the Back office
    When they enter a max dataset file size below 20 MB or above 1024 MB and save
    Then the field shows the allowed range and nothing is sent
    And a refusal from the server for that field is shown on the field