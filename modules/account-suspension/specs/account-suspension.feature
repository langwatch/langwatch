Feature: Suspending an abusive account
  One operation switches a person off, ends every credential they hold and stops what runs in
  the organizations only they belong to. It can be undone: unsuspend gives back sign-in, never
  the credentials. One decision may name several people. Every step calls its owner's API, and a
  run that fails part way is finished by a sweep, then alerted. ADR-209.

  Background:
    Given Olivia holds the platform-operator grant and has a passkey
    And Sam has an account, a browser session, a CLI login and an API key of his own
    And Sam is the only member of "Sam's org", which has a project with a trigger, a virtual key, an organization API key, a live legacy project key and a workflow runner

  @unit
  Scenario: A suspension switches the person off and ends every credential
    When Olivia suspends Sam with the reason "abuse report"
    Then Sam's account is retired, which ends his browser sessions and CLI logins
    And his membership of "Sam's org" stays enabled, since an organization keeps its last administrator
    And his own API key and the organization's API key are revoked with the cause "suspended"
    And the project's legacy key is retired
    And the organization's virtual key is revoked
    And the project's trigger is turned off
    And the project's workflow runner is stopped
    And the answer counts each change

  @unit
  Scenario: A suspension writes an audit row naming everyone involved
    When Olivia suspends Sam with the reason "abuse report"
    Then the audit log holds an "accountSuspension.suspended" row on Sam
    And it names Olivia, the reason and the counts of what changed

  @unit
  Scenario: An organization with another active member is left alone and reported
    Given Sam is also a member of "Shared org", which has another enabled member, a trigger and a virtual key
    When Olivia suspends Sam
    Then Sam's membership of "Shared org" is disabled
    And no organization key, legacy project key, virtual key, trigger or runner of "Shared org" changes
    And the answer lists "Shared org" as needing a person, with what it holds

  @unit
  Scenario: An organization whose other enabled member is a retired account is switched off
    Given Sam shares "Pair org" with Tom, whose account is retired but whose membership was kept as its last administrator
    When Olivia suspends Sam
    Then "Pair org" counts as Sam's own, and its keys, triggers and runners are switched off

  @unit
  Scenario: In a shared organization only the virtual keys that are the person's own are revoked
    Given Sam is also a member of "Shared org" with Ravi
    And in "Shared org" Sam created one virtual key, a second is attributed to Sam and Ravi created a third
    When Olivia suspends Sam
    Then Sam's two virtual keys in "Shared org" are revoked and counted as attributed virtual keys
    And Ravi's virtual key, and the triggers and runners of "Shared org", stay as they were
    And the answer still lists "Shared org" as needing a person

  @unit
  Scenario: A failed attributed virtual key step is named and finished by the next run
    Given the attributed virtual key step fails while suspending Sam
    Then the suspension stays "suspending" and names "attributed_virtual_keys"
    When the step works again and Olivia suspends Sam again
    Then Sam's virtual keys in "Shared org" are revoked and the suspension is "active"

  @unit
  Scenario: Suspending twice gives the same end state
    Given Olivia suspended Sam
    When Olivia suspends Sam again
    Then nothing more changes and the answer counts no new change
    And Sam still has exactly one open suspension

  @unit
  Scenario: A suspension that failed part way is finished by the next run
    Given the virtual key step failed while suspending Sam
    Then the suspension stays "suspending" and names the failed step
    When Olivia suspends Sam again
    Then every step is done and the suspension is "active"

  @unit
  Scenario: A suspension whose organizations cannot be read still switches the account off
    Given the organizations Sam belongs to cannot be read
    When Olivia suspends Sam
    Then Sam is held, his account is retired and his own keys are revoked
    And the suspension stays "suspending" and names every organization step as failed
    When the organizations can be read again and the next run finishes it
    Then the suspension is "active"

  @unit
  Scenario: A step that fails part way keeps the count of what it changed
    Given Sam shares two organizations with Ravi
    And disabling his second membership fails
    When Olivia suspends Sam
    Then the answer counts the one membership that was disabled and names the step as failed

  @unit
  Scenario: A lift claimed while a run is under way leaves the account lifted
    Given Olivia's suspension of Sam is setting his hold
    When Olivia lifts it at that moment
    Then the run stops, and Sam ends up active with no hold
    But when Sam was suspended again before the old run gave anything back, the newer suspension keeps its hold

  @unit
  Scenario: A membership the run disables as a lift lands is enabled again
    Given Olivia's suspension of Sam is disabling his membership of a shared organization
    When Olivia lifts it at that moment
    Then his membership of that organization ends up enabled
    And when enabling it fails, the suspension stays "lifting" and the next lift enables it

  @unit
  Scenario: A runner the run stops as a lift lands is started again
    Given Olivia's suspension of Sam is stopping his project's workflow runner
    When Olivia lifts it at that moment
    Then the runner ends up running

  @unit
  Scenario: A new suspension waits until an earlier lift has finished
    Given Olivia's lift of Sam's suspension finished part way
    When Olivia previews or suspends Sam again
    Then it is refused with "account_suspension_lift_unfinished" and nothing changes
    When Olivia lifts it again and the lift finishes
    Then Olivia can suspend Sam again

  @unit
  Scenario: A suspension refused by a lift that finished meanwhile asks for a fresh look
    Given Sam's lift was reopened just before Olivia suspends Sam again
    When the reopened lift finishes before the refusal is reported
    Then it is refused with "account_suspension_decision_changed", not as an unfinished lift

  @unit
  Scenario: A lift signed for one suspension never lifts a newer one
    Given Olivia signed the lift of Sam's suspension
    When that suspension is lifted and Sam is suspended again before her lift runs
    Then her lift is refused with "account_not_suspended" and Sam's new suspension stays open

  @unit
  Scenario: A lift attempt overtaken by a newer one changes nothing more and never finishes the lift
    Given Olivia's lift of Sam's suspension is paused part way
    When a newer lift attempt of the same suspension starts
    Then the paused attempt stops at its next step and cannot mark the suspension "lifted"
    And when the newer attempt finished and Sam was suspended again, the paused attempt leaves his new hold in place

  @unit
  Scenario: A lift finds the unfinished lift whatever order its suspensions sort in
    Given Sam's earlier suspension was lifted and a later one is "lifting", both stamped at the same moment
    When Olivia unsuspends Sam
    Then the "lifting" suspension is the one finished

  @unit
  Scenario: A signed suspension runs only over the suspension it was signed for
    Given Olivia signed the suspension of Sam while his earlier suspension was open
    When that suspension is lifted before her decision runs
    Then her decision is refused with "account_suspension_decision_changed" and no new suspension is written

  @unit @integration
  Scenario: A signed first suspension is refused when another came and went meanwhile
    Given Olivia signed the suspension of Sam while he had no suspension
    When another suspension of Sam is written and lifted before her decision runs
    Then her decision is refused with "account_suspension_decision_changed" and no new suspension is written

  @unit
  Scenario: A run that writes its hold after a newer suspension started hands the hold to it
    Given Olivia's suspension of Sam is about to set his hold
    When it is lifted and Sam is suspended again before that hold is written
    Then the newer suspension holds the account, and lifting it gives sign-in back

  @unit
  Scenario: A run whose newer suspension was lifted while it yielded gives its hold back
    Given Olivia's suspension of Sam is about to set his hold
    When it is lifted, Sam is suspended again, and that lift finishes while the run yields
    Then the older lift is run again and Sam can sign in

  @unit
  Scenario: A run's late deactivation never outlasts a newer suspension's lift
    Given Olivia's suspension of Sam is about to deactivate his account
    When it is lifted, Sam is suspended again, and that lift restores sign-in first
    Then the older run gives the account back as it yields, and Sam can sign in

  @unit
  Scenario: A newer suspension never counts an older run's late deactivation as a retirement
    Given Olivia's suspension of Sam is lifted just before its run deactivates his account
    When Sam is suspended again before that run yields
    Then lifting the newer suspension reactivates Sam, whether it is lifted before or after the run yields

  @unit
  Scenario: A late hand-over never takes the hold from a newer suspension
    Given an older run is about to hand Sam's hold to the suspension it yielded to
    When that suspension is lifted and Sam is suspended a third time first
    Then the third suspension keeps the hold, and lifting it releases the hold

  @unit
  Scenario: A membership a lift could not give back keeps the lift open
    Given giving back Sam's membership of "Shared org" fails while Olivia lifts his suspension
    Then the lift names "memberships" as not finished and the suspension stays "lifting"
    When it works again and Olivia lifts again
    Then his membership is enabled and the suspension is "lifted"

  @unit
  Scenario: A membership the organization is busy with keeps the lift open
    Given "Shared org" answers that a seat change is under way when Sam's membership is given back
    When Olivia unsuspends Sam
    Then the lift names "memberships" as not finished and the suspension stays "lifting"

  @unit
  Scenario: A membership the organization refuses to take back is named and the lift finishes
    Given "Shared org" has no free seat for Sam
    When Olivia unsuspends Sam
    Then the answer names "Shared org" with "member_seat_limit_reached" and the suspension is "lifted"

  @unit
  Scenario: A large organization does not hide the person's own membership
    Given Sam is the last of more members than one page of an organization lists
    When Olivia suspends Sam
    Then his membership of that organization is disabled and reported as shared

  @unit
  Scenario: Unsuspend gives back sign-in and nothing else
    Given Olivia suspended Sam
    When Olivia unsuspends Sam with the reason "appeal accepted"
    Then Sam's account is active again and his membership of the organization he shares is enabled again
    And his workflow runners are started again
    And his keys, legacy project keys, virtual keys, sessions, CLI logins and triggers stay off, and the answer says so
    And the audit log holds an "accountSuspension.lifted" row naming Olivia and the reason

  @unit
  Scenario: Unsuspend re-enables only the memberships the suspension disabled
    Given Sam's membership of "Old org" was already disabled before the suspension
    When Olivia suspends and then unsuspends Sam
    Then his membership of "Old org" is still disabled

  @unit
  Scenario: Unsuspending a person with no open suspension is refused
    When Olivia unsuspends Sam, who is not suspended
    Then it is refused with "account_not_suspended"

  # ADR-223: in enforce, a company the sign-up screening refuses switches its founder off through
  # this same operation, with no operator behind it; the screening is the actor.
  @unit
  Scenario: The sign-up screening switches an account off through the same operation
    When the sign-up screening refuses a company Sam created
    Then Sam is suspended as by any operator, the actor named the sign-up screening with its screening id
    And the account is retired and audited as the system's sign-up screening
    And the same refusal delivered again, even after a lift, suspends Sam no second time

  @unit
  Scenario: A platform operator cannot be suspended
    When Olivia suspends Priya, who holds the platform-operator grant
    Then it is refused with "account_suspension_operator_refused" and nothing changes

  @unit
  Scenario: Nobody suspends themself
    When Olivia suspends herself
    Then it is refused with "account_suspension_self_refused" and nothing changes

  @unit
  Scenario: An unknown person is refused by name
    When Olivia suspends a user id that names nobody
    Then it is refused with "account_suspension_user_not_found"

  @unit
  Scenario: A preview lists what a suspension would change and changes nothing
    When Olivia previews suspending Sam
    Then the answer lists "Sam's org" as his own and every shared organization as needing a person
    And nothing changes

  @unit
  Scenario: A preview names the organizations where the person holds a paid seat
    Given Sam holds an enabled seat in "Acme Ltd", on a paid plan
    When Olivia previews suspending Sam
    Then the answer names "Acme Ltd" as an organization where Sam holds a paid seat
    And a person with no paid seat has none named
    And when the paid seats cannot be read, the preview still answers with none named and logs the failure by the person's id

  @unit
  Scenario: The Ops passkey signature applies once
    Given the challenge Olivia signed to suspend Sam
    When Sam is suspended
    Then the challenge for the same suspension differs, so the same signature cannot run it again
    And changing the person or the reason changes the challenge

  @unit
  Scenario: An agent approval reads each person's suspension as a passkey signs it
    Given Sam was never suspended
    Then his basis reads none
    When Sam is suspended, a lift of it is claimed, and the lift finishes
    Then his basis reads that suspension open, then lifted with the lift unfinished, then lifted

  @unit
  Scenario: An Ops signature over an unfinished lift never suspends anew
    Given a lift of Sam's suspension is under way
    And Olivia signs a suspension of Sam in Ops
    When the lift finishes before she submits it
    Then her signature is refused and no new suspension is written

  @unit
  Scenario: The Ops passkey signs the whole list of people
    Given the challenge Olivia signed to suspend Sam and Tom
    Then adding or removing a person changes the challenge
    And naming the same people in another order does not

  @unit
  Scenario: One decision suspends several people, each on their own row
    When Olivia suspends Sam and Tom with the reason "abuse report"
    Then Sam and Tom each have their own suspension with that reason
    And the answer holds one result per person, in the order named

  @unit
  Scenario: A refusal for one person does not stop the others
    When Olivia suspends Sam, Priya who holds the platform-operator grant, herself and a user id that names nobody
    Then Sam is suspended
    And the answer refuses Priya with "account_suspension_operator_refused", Olivia with "account_suspension_self_refused" and the unknown id with "account_suspension_user_not_found", each by user id

  @unit
  Scenario: A decision names one to 25 different people
    Then a decision naming 1 or 25 people is valid
    And one naming nobody, 26 people or the same person twice is refused as invalid

  @unit
  Scenario: The sweep finishes a suspension that failed part way, without a new approval
    Given the virtual key step failed while an approved agent suspended Sam, more than two minutes ago
    When the virtual key step works again and the sweep runs
    Then every step is done and the suspension is "active"
    And it still names the agent and its approver as the actor, and nobody approved again

  @unit
  Scenario: The sweep leaves a run that may still be going alone
    Given Sam's suspension failed part way less than two minutes ago
    When the sweep runs
    Then nothing is retried and its retry count stays 0

  @unit
  Scenario: A suspension that keeps failing is marked failed and raises an alert
    Given the virtual key step fails on every run while suspending Sam
    When the sweep has retried Sam's suspension 5 times
    Then the suspension is "failed" and names the virtual key step
    And the error "account suspension failed after retries" is logged once, naming the suspension, the person and the step
    And the next sweep does not retry it

  @unit
  Scenario: An operator's run of a failed suspension retries it
    Given Sam's suspension is "failed"
    When the step works again and Olivia suspends Sam again
    Then the suspension is "active" and its retry count is 0

  @unit
  Scenario: A failed suspension can still be lifted
    Given Sam's suspension is "failed"
    When Olivia unsuspends Sam with the reason "appeal accepted"
    Then the suspension is "lifted"

  @unit
  Scenario: The sweep runs on the worker every five minutes
    Then the account suspension sweep is a scheduled process manager waking every five minutes
    And each wake asks for one sweep, keyed by the wake

  @integration
  Scenario: A suspension is recorded once per person in Postgres
    Given an open suspension for Sam in Postgres
    When a second open suspension for Sam is written
    Then the write is refused and the first stays

  @integration
  Scenario: Postgres refuses a new suspension while a lift is still restoring
    Given a suspension of Sam in Postgres whose lift is still restoring
    When a new open suspension for Sam is written
    Then the write is refused

  @integration
  Scenario: Postgres writes one person's suspensions one at a time
    Given a signed first suspension of Sam is waiting to be written
    When another suspension of Sam is written and lifted while it waits
    Then the signed suspension is refused, as its basis changed

  @integration
  Scenario: A later suspension sorts after the earlier ones whatever its server's clock says
    Given a suspension of Sam that was lifted
    When another suspension of Sam is written with a timestamp before it
    Then the newer one is the newest, and a write signed over the earlier one is refused
    And a run of it that stops at once is rerun by the sweep after the usual quiet time

  @integration
  Scenario: A reopened lift is finished only by the attempt that takes it over
    Given a lift of Sam's suspension that a run reopened after the lift's restore
    When the earlier lift attempt finishes before the reopened lift starts
    Then the suspension is still lifting
    And only the attempt that took the reopened lift over marks it lifted

  @unit
  Scenario: Every Ops suspension procedure asks the platform-operator permission
    Then each suspension procedure declares "ops:manage" on the platform, hidden when refused
    And the door refuses a signed-in person without the platform-operator grant before it runs

  @integration
  Scenario: The Ops suspension needs a passkey over exactly what it does
    When Olivia suspends Sam with a passkey signature over another person or reason
    Then it is refused with "passkey_assertion_refused" and nothing changes

  @integration
  Scenario: The Ops page suspends an account with a reason and a passkey
    Given Olivia opens the suspensions page in Ops
    When she enters Sam's id and a reason, reads the preview and confirms with her passkey
    Then Sam is listed as suspended with the reason and the counts

  @integration
  Scenario: The Ops switch-off dialog warns about a paid seat and still lets the operator go on
    Given Olivia opens the suspensions page in Ops
    When she looks up Sam, who holds a paid seat in "Acme Ltd"
    Then the preview warns that Sam holds a paid seat and names "Acme Ltd"
    And a person with no paid seat shows no such warning
    And a person with paid seats in several organizations has them named in one sentence
    And she can still give a reason and confirm with her passkey

  @integration
  Scenario: The Ops page suspends several accounts with one reason and one passkey
    Given Olivia opens the suspensions page in Ops
    When she enters the ids of Sam, Tom and Priya who holds the platform-operator grant, and a reason
    Then the preview shows Sam and Tom, and Priya as refused
    When she confirms with her passkey
    Then the page lists Sam and Tom as suspended and names Priya as refused
    And the dialog's heading says 2 of the 3 accounts were suspended

  @integration
  Scenario: The Ops page says when a suspension finished only part way
    Given Olivia suspends Sam and taking his memberships away fails
    Then the dialog's heading says the account was suspended part way
    And it says what was switched off and names the step that did not finish

  @integration
  Scenario: The Ops page says when a lift took the suspension back while it ran
    Given Olivia suspends Sam and a lift of that suspension lands while it runs
    Then the dialog's heading says the suspension was lifted before it finished
    And it does not say what was switched off as if Sam were still suspended
    And a batch counts Sam among the accounts not suspended

  @integration
  Scenario: The Ops page shows a suspension that failed, with the step that failed
    Given Sam's suspension is "failed" at the virtual key step
    When Olivia opens the suspensions page in Ops
    Then Sam's row says it failed, names the virtual key step and the retries

  @integration
  Scenario: The Ops page lifts a suspension with a reason and a passkey
    Given Sam is listed as suspended
    When Olivia unsuspends him with a reason and her passkey
    Then Sam is listed as lifted and the page says which credentials stay revoked, legacy project keys included

  @integration
  Scenario: The Ops page names the steps a lift could not finish
    Given Olivia lifts Sam's suspension and giving his account back fails
    Then the dialog says the lift finished part way and names the step
    And it does not say his account stays deactivated

  @integration
  Scenario: A failed refresh keeps the suspensions on screen
    Given the Ops page lists Sam's suspension
    When refreshing the list fails
    Then the page says so above the list and still shows Sam's suspension

  @integration
  Scenario: No scheduled topic clustering runs after the only member is suspended
    Given Sam and Ravi are each the only member of an organization whose project has daily topic clustering armed
    When Olivia suspends Sam and a day passes
    Then the clustering of Ravi's project runs
    And none runs for Sam's project

  @integration
  Scenario: Scheduled topic clustering resumes after the suspension is lifted
    Given Sam is suspended and his project's daily topic clustering was passed over
    When Olivia lifts the suspension and the next day passes
    Then the clustering of Sam's project runs from the schedule it already had
