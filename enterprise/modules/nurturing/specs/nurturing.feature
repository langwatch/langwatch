Feature: Nurturing sends the signals its owners record
  Nurturing's own subscribers hear the owners' events and send Customer.io and
  PostHog what main sent. An owner may also record a signal: it lands as an
  event on nurturing's pipeline, and nurturing's subscriber sends it once. Who
  hears an organization's fact: see organization-member-facts.feature.

  @unit
  Scenario: An owner's signal lands on nurturing's pipeline keyed by its source event
    Given an owner records a signal for one of its events
    When the same signal is recorded again for that event
    Then both land under the same aggregate and idempotency key

  @unit
  Scenario: A created scenario reaches PostHog and Customer.io with main's attributes
    Given a person created a scenario in a project
    When its signal is delivered
    Then PostHog receives scenario_created with the project
    And Customer.io receives scenario_created and no scenario count

  @unit
  Scenario: A first trace reaches PostHog and Customer.io, against the organization's admin
    Given a project's first trace named its SDK
    When its signal is delivered
    Then PostHog receives first_trace_integrated with the SDK language, framework and project
    And Customer.io is told has_traces, the SDK and the first trace's time, and receives first_trace_integrated

  @unit
  Scenario: A scenario in an onboarding experiment carries its variant to PostHog
    Given a person created a scenario in an organization the onboarding experiment assigned a variant
    When its signal is delivered
    Then PostHog's scenario_created carries onboarding_variant and the experiment property

  @unit
  Scenario: A connected agent's successful scenario run reaches PostHog against the admin
    Given a scenario run against a connected agent finished with a verdict
    When its signal is delivered
    Then PostHog receives scenario_run_succeeded with the scenario, the run, connected_agent and the experiment property
    And Customer.io receives nothing

  @unit
  Scenario: A created workflow tells Customer.io the project's workflow count
    Given a person created a workflow in a project
    When its signal is delivered
    Then Customer.io is told the workflow count and receives workflow_created with the workflow and project

  @unit
  Scenario: A completed checkout marks the organization's PostHog group as subscribed
    Given an organization completed a checkout
    When its signal is delivered
    Then PostHog receives subscription_created against the organization
    And the organization's group properties say it has an active subscription since the checkout

  @unit
  Scenario: A redelivered signal is sent once
    Given a signal was delivered
    When the same signal is delivered again
    Then its sinks received it once

  @unit
  Scenario: Trace, simulation and evaluation updates to Customer.io are debounced per tenant
    Given a trace update signal for a tenant was just delivered to Customer.io
    When a second trace update signal for the same tenant is delivered within five minutes
    Then Customer.io receives the update once

  @unit
  Scenario: With no sink configured a signal is recorded and nothing is sent
    Given the deployment named neither a Customer.io key nor a PostHog key
    When a signal is delivered
    Then nothing is claimed and nothing is sent

  # Customer.io runs on multiple identifiers: a profile born with only an id fails every email
  # automation ("undefined variable: customer.email"). The address is read fresh, never stored.
  @unit
  Scenario: Every Customer.io identify carries the person's email, or is not sent
    Given nurturing sends Customer.io identifies for one person or a batch of members
    When the user module holds a person's email
    Then that person's identify carries it, the batch's addresses read in one query
    And a person with no email, or one the user module does not know, gets no identify

  @unit
  Scenario: A Customer.io track goes behind an identify that carries the person's email
    Given a Customer.io track creates the person's profile when none exists
    When nurturing tracks an event for a person
    Then the same request first identifies them with their email
    And a person with no email is tracked nothing

  @unit
  Scenario: A Customer.io track is held back when its identify is not taken
    Given a Customer.io track for a person with an email
    When Customer.io does not take the identify
    Then the track is not sent
    And an OrThrow caller is rejected with the failure, while a fire-and-forget caller resolves and reports it

  # Customer.io's Pipelines API answers 200 for a key it does not accept and drops the call,
  # unless the call asks for strict mode; a wrong key went unnoticed in December 2026.
  @unit
  Scenario: A Customer.io key that Customer.io refuses fails the call instead of looking delivered
    Given Customer.io does not accept nurturing's key
    When nurturing sends a call to Customer.io's Pipelines API
    Then the call asks for strict mode, so Customer.io answers 401
    And an OrThrow caller is rejected with the refusal
    And a fire-and-forget call is logged, but not sent again

  @unit
  Scenario: A Customer.io outage is logged and the delivery completes
    Given Customer.io answers every call with a server error
    When a created scenario's signal is delivered
    Then the delivery completes and the failure is reported

  # Dropped (Alex, "ids only"/payload ruling, 2026-09-29): nurturing now reads the email and
  # name from UserApi at signed_up delivery, so it is no longer peerless. Faking every peer
  # UserApi itself needs is disproportionate to an isolated boot check; the api and worker
  # installation tests (apps/api, apps/worker) already boot nurturing for real, with UserApi
  # provided, and assert it records a signal.

  # Evaluation milestones (Alex, 2026-09-30, option D1a): nurturing names the admin and counts
  # evaluations from its own store, fed by project's created event and evaluation's completion
  # fact. Accepted wire difference: evaluation_count restarts from zero at the cutover.
  @unit
  Scenario: The evaluation milestone names the admin from project's created event
    Given project's created event named the organization's admin
    When an evaluation in that project settles
    Then Customer.io is told about it against that admin, with nurturing's own count of the organization's evaluations

  # Batched (Alex, 2026-10-20): a busy project can settle evaluations far faster than
  # nurturing's work for each one (a queue hop, three Postgres reads and writes, Customer.io)
  # can keep up with, and they queued behind each other. Nurturing's busy lanes now queue per project and drain a
  # backed-up project's facts together, up to 200 at a time; an idle project's fact is a batch
  # of one, so nothing waits on a timer.
  @unit
  Scenario: A backed-up project's settled evaluations are counted in one step and send one update
    Given three evaluations in a project settled while its lane was busy
    When nurturing takes them as one batch
    Then the organization's evaluation count rises by three in one step
    And Customer.io is told the new count once
    And PostHog receives evaluations_completed once, with a count of three and the project

  @unit
  Scenario: The batch that counts an organization's first evaluations sends its milestone once
    Given an unseeded organization with no evaluation counted yet
    When two of its evaluations settle and one batch counts them
    Then first_evaluation_created is sent once, against the admin

  @unit
  Scenario: A counted evaluation tells the organization's Company it has evaluation results and its count
    Given an evaluation_completed signal naming its organization
    When the signal is delivered
    Then Customer.io groups the admin into that organization with has_evaluation_results true and the evaluation_count

  @unit
  Scenario: The organization's first counted evaluations set first_evaluation_at on its Company
    Given an evaluation_completed signal naming its organization, marked first
    When the signal is delivered
    Then the Company is sent first_evaluation_at as well

  @unit
  Scenario: A debounced evaluation batch still updates the organization's Company
    Given an evaluation_completed signal naming its organization was delivered, and its tenant is debounced
    When a second signal for the same tenant is delivered within the debounce window
    Then Customer.io receives both Company group updates and the admin's identify and track once

  @unit
  Scenario: An evaluation signal recorded before it named its organization updates no Company
    Given an evaluation_completed signal with no organization
    When the signal is delivered
    Then Customer.io receives no group call for it

  @unit
  Scenario: A reported evaluation is counted as a settled evaluation of its project
    Given evaluation reports a batch of a project's evaluations
    When nurturing's reported lane handles the batch
    Then the evaluations are counted in one call, each under the event's tenant as its project
    And the same evaluation reaching the settled lane is counted under the same project and evaluation, so its claim holds

  @unit
  Scenario: A failed evaluation attempt is not counted
    Given nurturing's pipeline
    Then no lane counts evaluation's attempt-failed fact

  @unit
  Scenario: A redelivered settled evaluation is counted once
    Given an evaluation settled and was counted
    When the same settled evaluation is delivered again, in the same batch or a later one
    Then it is not counted again

  @unit
  Scenario: A batch that fails counting is retried without counting twice
    Given a batch of settled evaluations is being counted
    When counting it fails
    Then the batch fails and the queue retries it
    And no evaluation in it is counted a second time

  @unit
  Scenario: A batch whose claims cannot all be taken is retried whole
    Given a batch of settled evaluations is being claimed
    When taking one of its claims fails
    Then the batch gives back the claims it took and fails
    And the queue's retry counts every evaluation in it once

  @unit
  Scenario: A failed delivery does not hold back the rest of the batch
    Given a batch of settled evaluations spans two projects
    When sending the first project's signal fails
    Then the second project is still counted and its signal sent
    And the batch fails, but the retry counts neither project a second time

  @unit
  Scenario: A backed-up project's finished runs are counted in one step
    Given two runs in a project finished while its lane was busy, one delivered twice
    When nurturing takes them as one batch
    Then the organization's run count rises by two, told once under the latest run

  @unit
  Scenario: A backed-up project's traces tell Customer.io once
    Given several traces in a project were received while its lane was busy
    When nurturing takes them as one batch
    Then trace_received is sent once, for the latest trace
    And the project's active day is sent once per day the traces fell on

  @unit
  Scenario: A seeded organization's first counted evaluation is not its first milestone
    Given nurturing learned an organization from project's backfill
    When the first evaluation nurturing counts for it settles
    Then no first_evaluation_created is sent and the traits carry the count since the cutover

  # Project's backfill records no creation for a project that has one: one created fact per
  # project, keyed "<project>:created". A backfilled fact of another of its projects does seed the
  # organization, whichever lands first (seeded is known OR new, row 5a below).
  @unit
  Scenario: A redelivered project creation leaves a live organization unseeded
    Given nurturing learned an organization from a live project creation
    When the same creation fact is delivered again, once or many times
    Then the organization stays unseeded and its first evaluation still raises the milestone

  # Migration plan D.1 (DATA-NURTURING-GUARD): seeded is computed at read, so it also covers
  # organizations already stored unseeded. The cutover is a constant in the owner-signals rules.
  @unit
  Scenario: An organization that held a project before the cutover never gets a first milestone
    Given an organization whose earliest project was created before nurturing's cutover
    And nurturing learned it unseeded from a new project's live creation
    When the first evaluation and the first finished simulation run nurturing counts for it settle
    Then neither first_evaluation_created nor first_simulation_ran is sent

  @unit
  Scenario: An organization whose projects all came after the cutover still gets its first milestone
    Given an organization whose earliest project was created after nurturing's cutover
    When the first evaluation nurturing counts for it settles
    Then first_evaluation_created is sent once

  @unit
  Scenario: An organization with no project its owners hold is not seeded by the cutover
    Given nurturing learned an organization unseeded and project's table holds none of its projects
    When nurturing reads whether it is seeded
    Then only the stored flag decides

  @integration
  Scenario: Nurturing reads an organization's earliest project through its teams
    Given an organization with projects in its teams, one of them archived
    When an evaluation in one of them is counted
    Then the organization's earliest project creation, archived included, comes with the count

  # Round 46 E1 (R40): nurturing places a project through project's and organization's tables,
  # never a copy, so a project created before the cutover counts toward its organization.
  @unit
  Scenario: An evaluation in a project nurturing never saw created counts toward its organization
    Given nurturing learned an organization from a live project creation
    And another of its projects was created before the cutover, so nurturing never saw it created
    When an evaluation in that older project settles
    Then nurturing counts it toward the organization

  @integration
  Scenario: Concurrent events recording one organization leave one row and raise no error
    Given several events record the same organization at once
    When they all settle
    Then every one succeeds and the organization has one row

  # Admin map (projections build plan, row 5a): the admin and seeded flag are folded order-free
  # from project's created facts, so a late, redelivered or replayed fact leaves the row as live
  # delivery would. The admin is the latest-stamped one, no longer the latest delivered; seeded
  # turns on for any backfilled fact, no longer only the first delivered.
  @unit @integration
  Scenario: The organization's admin is the latest-stamped one whatever order the facts land in
    Given project's created facts for one organization naming admins at different stamps
    And a later fact naming no admin, from project's backfill
    When they land in one order, or in its reverse
    Then the organization's admin is the one the latest-stamped fact naming an admin names
    And the organization is seeded

  @integration
  Scenario: A redelivered project-created fact leaves the organization's row as it was
    Given nurturing folded a project's created fact into its organization's row
    When the same fact is delivered again
    Then the row is unchanged, its update time included

  @unit
  Scenario: An evaluation in an organization nurturing never learned raises nothing
    Given a project its owners hold, in an organization nurturing never learned
    When an evaluation in that project settles
    Then nothing is counted and no milestone is raised

  @integration
  Scenario: Nurturing reads a project's organization through its team
    Given a project stored by project, in a team organization stores under an organization
    And nurturing learned that organization
    When an evaluation in that project is counted
    Then the organization's evaluation count rises by one

  # Round 35 (Alex, 2026-10-08): user's created fact is identify only; sign-ups keep their own facts.
  @unit
  Scenario: A minted account is identified to PostHog and Customer.io, with no signed_up
    Given user records "lw.user.created" for an account minted by any path
    When the fact is delivered, once or many times
    Then PostHog and Customer.io each learn the person once, the address, name and first name read fresh from UserApi
    And no signed_up milestone is tracked

  @unit
  Scenario: A backfilled created fact is not sent to PostHog or Customer.io
    Given user's seed step records "lw.user.created" with backfilled set for an older account
    When the fact is delivered
    Then nothing is sent to PostHog or Customer.io

  @unit
  Scenario: Simulation sync jobs the previous release queued reach nurturing's finished-run lane
    Given the previous release queued "lw.simulation_run.finished" jobs under "simulation_processing:reactor:customerIoSimulationSync"
    When nurturing's pipeline is built
    Then it aliases that key to its peer lane "simulationRunFinished" for one release
    And the run is counted once, since the lane claims each run before it counts

  @unit
  Scenario: Evaluation sync jobs the previous release queued reach nurturing as a settled evaluation
    Given the previous release queued a completed evaluation's job under "evaluation_processing:reactor:customerIoEvaluationSync" with its fold state
    When nurturing's pipeline is built and the job's body is read through the alias
    Then the body is the settled-evaluation fact for the evaluation's project, keyed like the one evaluation now records
    And nurturing's "evaluationCompleted" lane parses it, so the evaluation is counted once

  @unit
  Scenario: Trace sync jobs the previous release queued are acknowledged, not sent twice
    Given the previous release queued jobs under "trace_processing:reactor:customerIoTraceSync"
    When nurturing's pipeline is built
    Then it tombstones that key for one release
    And the first-trace and trace-received signals still reach nurturing through trace's "projectMetadata" lane, queued beside it under its unchanged key

  # Sign-up review (ADR-223): only accepted sign-ups reach Customer.io.

  @unit
  Scenario: A held sign-up reaches Customer.io with nothing
    Given a sign-up waits on review
    When its account is created, and it joins, renames its organization, signs up or uses the app
    Then Customer.io is sent no identify, group, track or trait update about that person

  @unit
  Scenario: A new account nobody holds is identified at once
    Given no hold is recorded for the account: screening has not run yet, is switched off, or ended in its own error
    When the account is created
    Then the person is identified to Customer.io

  @unit
  Scenario: A failed hold read sends nothing and the delivery is retried
    Given whether a person is held cannot be read
    When their sign-up, a join, a first trace, a first coding-agent session, an invite or SSO join, a claimed gateway, governance or variant fact, or another send that retries is delivered
    Then nothing is sent or marked for that person, and the delivery fails so its job retries
    And once the read works, a person who is not held is sent the fact exactly once

  @unit
  Scenario: A join whose second hold read fails is retried, not dropped
    Given the first read of whether a joining person is held works
    And a second read in the same delivery fails
    When the join is delivered
    Then the delivery fails so its job retries, and joined_organization is not used up
    And the retry, once the read works, tracks joined_organization once

  @unit
  Scenario: A failed hold read on a direct send sends nothing and is logged
    Given whether a person is held cannot be read
    When a fact sent at once is delivered about them: their new account, a session, a seat change, a team invitation, a member fact, a coding agent's member or own-session traits, a milestone other than the first trace, or a self-hosted report
    Then nothing is sent to Customer.io for that call, and it is not retried
    And one error is logged naming the call, the person's id, the organization's id when known and the error's class, with no email, name, trait value or error message
    And the delivery does not fail because of it
    And in a call about several people, only those whose own hold cannot be read are left out

  @unit
  Scenario: Single hold reads after a failed read of several go a few at a time
    Given whether several people are held cannot be read in one read
    When each person's hold is read on their own instead
    Then only a few of those reads run at once
    And once every read in a group fails, the rest are not read and nothing is sent to them

  @unit
  Scenario: A one-time send dropped on a failed hold read is sent by a later fact
    Given whether a person is held cannot be read as a once-only or coding-agent send goes out
    When a later fact of the same kind is delivered once the read works
    Then the send is made, since the dropped one was not recorded as sent
    And a once-only send's failed delivery fails its job, so the job's own retry can send it too

  @unit
  Scenario: A failed hold read in a shared sweep skips only that person or organization
    Given the email verified sync or the trace window sweep reaches two people or organizations
    And whether one of them is held cannot be read
    When the sweep runs
    Then nothing is sent for that one, and the other is still sent
    And the email verified sync completes, counting that person as skipped
    And the trace window sweep then fails, so it retries
    And a call Customer.io refuses still fails the trace window sweep, so it retries

  @unit
  Scenario: A failed hold read while mirroring usage onto members fails the sync
    Given whether a member is held cannot be read
    When an organization's usage is mirrored onto its members
    Then the sync fails, so its job retries

  @unit
  Scenario: A failed hold read before trace_active_day fails the sync
    Given whether a member is held cannot be read
    When a usage sync reaches the organization's trace_active_day events
    Then none is sent or claimed, and the sync fails so its job retries

  @unit
  Scenario: An accepted held sign-up is identified with how long it waited
    Given a held sign-up
    When staff accept it, clearing two screenings
    Then the person is identified once, then "signup_accepted" is tracked once with waited_seconds
    And no reason and no screening detail is sent
    And a send Customer.io refuses is retried

  @unit
  Scenario: An Accept that lands before its hold is settled waits for the settlement
    Given a held sign-up whose accepted fact arrives while organization still holds it
    When the fact is delivered
    Then Customer.io is sent nothing and the delivery fails, so its job retries
    And the retry once the hold is settled sends everything once

  # A job retries 25 times over about 1 to 2.5 hours, then blocks its group with the job kept.
  @unit
  Scenario: An Accept pressed again after its retries ran out sends the whole replay
    Given an accepted fact whose every delivery failed while the person was still held
    When staff accept it again and the hold is settled
    Then the whole replay is sent once, ending with "signup_accepted"

  # An Accept's claims are leased for two minutes until its replay went; the queue redelivers a dead job after 300s.
  @unit
  Scenario: A hung Accept does not block a later one, and both send under the same ids
    Given an Accept's replay whose job hangs or dies after taking its claims
    When the acceptance is delivered again once the two-minute lease has run out
    Then it replays everything again, "joined_organization" included
    And every track either job sends carries the same fixed message id, so Customer.io keeps one

  # Each accepted fact queues in its own group, so a job whose retries ran out blocks only itself.
  @unit
  Scenario: A second Accept is sent while the first one's job is blocked
    Given an Accept whose job used every retry and blocked its queue group
    When staff accept again, publishing a second fact on the same screening
    Then the second fact's job runs in its own group and sends the whole replay
    And two Accepts delivered at the same moment send each call once: one replays, the other skips on its lease

  @unit
  Scenario: An Accept sends what was held back about an onboarded sign-up, in order
    Given a held sign-up that created an organization during onboarding
    When staff accept it
    Then Customer.io receives the person, the organization, "signed_up" with the stored answers and "signup_accepted", each once and in that order

  @unit
  Scenario: An accepted sign-up with no organization gets the person and the acceptance only
    Given a held sign-up in no organization
    When staff accept it
    Then Customer.io receives the person and "signup_accepted" only

  @unit
  Scenario: An Accept repeats no milestone already sent
    Given "signed_up" was sent before the sign-up was held
    When staff accept it
    Then "signed_up" is not sent again

  @unit
  Scenario: A repeated Accept sends nothing new
    Given an accepted sign-up
    When the same or a second acceptance is delivered
    Then Customer.io is sent nothing more

  # The Accept's claim is given back once its replay went: the held mark is what stops a repeat.
  @unit
  Scenario: A person held again after an Accept is sent what the second hold held back
    Given an accepted sign-up that a later screening holds again within a week
    And a join is held back while they wait the second time
    When staff accept them again
    Then Customer.io receives the join and "joined_organization" once, then "signup_accepted"

  @unit
  Scenario: A join held back is sent once on Accept
    Given a held sign-up that accepted an invitation
    When staff accept it
    Then Customer.io receives the join and "joined_organization" once

  @unit
  Scenario: An Accept keeps the person's sign-up date
    Given a held sign-up that onboarded, or that the SSO domain match added
    When staff accept it
    Then every identify the Accept sends carries the date the person signed up, not the Accept's

  @unit
  Scenario: An accepted sign-up has its current usage, plan and email-verified traits
    Given a held sign-up whose organization has a project with usage
    When staff accept it
    Then the person's email is told as verified, the organization's plan as free and its usage as it stands

  # The copies lag their facts, so the retry finds them.
  @unit
  Scenario: An Accept waits for the usage inputs of an organization the person signed up
    Given a held sign-up whose own organization has a project but no creation copy or no admin yet
    When staff accept it
    Then Customer.io is sent nothing and the acceptance fails so it retries
    And once both are recorded, the retry sends the usage and signup_accepted once

  # Bounded so usage inputs that are never recorded cannot keep signup_accepted back.
  @unit
  Scenario: An Accept gives up on usage inputs that are never recorded
    Given a held sign-up whose own organization has a project but never gets its usage inputs
    When staff accept it and the acceptance reaches its last attempt
    Then signup_accepted is sent without that organization's usage
    And a warning says the usage was skipped

  # An organization made before nurturing kept its creation copy never gets one.
  @unit
  Scenario: An Accept does not wait for usage inputs of an organization the person only joined
    Given a held person who joined an organization with a project but no creation copy
    When staff accept it
    Then signup_accepted is sent without that organization's usage

  @unit
  Scenario: An Accept keeps a plan bought while the person waited
    Given a held sign-up whose organization subscribed to a paid plan while it waited
    When staff accept it after it onboarded, accepted an invitation or was added by the SSO domain match
    Then the last plan the organization is told is the paid one, never free

  @unit
  Scenario: An accepted sign-up's current traits are told before its sign-up is
    Given a held sign-up that sent traces while it waited
    When staff accept it
    Then the person is identified, then their current traits are told, then "signed_up", then "signup_accepted"

  @unit
  Scenario: A failed read sends nothing and the acceptance is retried
    Given a held sign-up, one of whose current values cannot be read
    When staff accept it
    Then Customer.io is sent nothing, nothing is marked as sent and the failed step is logged with the user's id
    And the log line and the job's error name the step and the error's class only, never its message
    And the retry, once the read works, sends everything once

  @unit
  Scenario: A refused signed_up is sent on the retry
    Given a sign-up that is not held
    When Customer.io refuses "signed_up"
    Then its delivery fails, and the retry sends it

  @unit
  Scenario: A one-off send is not used up while the person is held
    Given a held person owed a send that happens once
    When it comes up while they are held
    Then it is not recorded as sent, and a later occurrence sends it

  @unit
  Scenario: Reading a mark writes nothing
    Given a send recorded as held back
    When the mark is read
    Then nothing is claimed or released

  @unit
  Scenario: An Accept tells what the person did while waiting
    Given a held sign-up whose organization used the product or subscribed while waiting
    When staff accept it
    Then the person's product and subscription flags are told as they stand, after the sign-up

  @unit
  Scenario: An Accept tells a coding agent used while the person waited
    Given a held sign-up whose organization had its first coding-agent session while waiting
    When staff accept it
    Then uses_coding_agent, the first session time and the agent types are told after the sign-up

  @unit
  Scenario: An Accept tells the one-off facts held back while the person waited
    Given a key's first request or a governance source's first data while the person was held
    When staff accept it
    Then has_app_request on the person, or has_governance_data on the organization, is told true
    And a held-back gateway or governance event is not sent on Accept: only its flag was kept
    And so virtual_key_created, key_budget_threshold and gateway_spend_without_budget stay unsent
    And governance_source_connected and governance_source_live stay unsent

  @unit
  Scenario: A held owner's budget warning is not sent and its claim is left to lapse
    Given a key whose owner is held
    When the key's budget crosses
    Then no key_budget_threshold is sent
    And its claim is left unconfirmed, so a later debit tries again

  # Retrying the old fact would send old spend figures, perhaps after the Accept.
  @unit
  Scenario: A budget warning is dropped, not retried, when the hold cannot be read
    Given whether a key's owner is held cannot be read
    When the key's budget crosses
    Then nothing is sent, the delivery succeeds and its claim is given back
    And a later debit sends the warning with its own figures

  @unit
  Scenario: An Accept tells the organization its onboarding variant
    Given a held sign-up whose organization was given an onboarding variant
    When staff accept it
    Then the organization's group call carries the variant as it reads now

  @unit
  Scenario: A sign-up marked held back is greeted on Accept even if the person mark failed
    Given the person mark could not be written while the sign-up was held
    And the sign-up itself was marked held back
    When staff accept it
    Then the sign-up and signup_accepted are sent

  @unit
  Scenario: A send marked held back as the Accept settles is still sent once
    Given a sign-up, a join or a one-off flag found held just before staff's Accept settles the hold
    When the Accept's replay runs before the send's held mark is written
    Then the send reads the hold again once marked, takes its mark back and is sent
    And "signed_up" and "joined_organization" carry the replay's message id, so Customer.io keeps one

  @unit
  Scenario: A staged send Customer.io refuses fails the Accept
    Given an Accept's identify or group call is held until its reads are done
    When Customer.io refuses it
    Then the Accept fails and is retried

  @unit
  Scenario: A sign-up that was not held is told nothing extra
    Given a person signs up without being held
    When the sign-up is identified to Customer.io
    Then the flags are told once, as for any new sign-up

  @unit
  Scenario: An Accept greets nobody who was not waiting, or who is switched off
    Given staff accept an account nothing was held back from, or one that is deactivated
    Then Customer.io is sent nothing

  @unit
  Scenario: A sign-up is identified with the first name when the name looks like one
    Given a person signs up with the name "Jane Doe"
    When the sign-up is identified to Customer.io
    Then the person's traits carry first_name "Jane"

  @unit
  Scenario: A sign-up with an email-like or one-letter name sends no first name
    Given a person signs up with the name "jane@acme.com", "J", "J Doe", "jdoe42", "j_doe", "jane.doe" or no name at all
    When the sign-up is identified to Customer.io
    Then the person's traits carry no first_name

  # A first trace, a first coding-agent session and a join (by invite or SSO) are sent awaited.
  @unit
  Scenario: A spent first trace, coding-agent session or join does not hold back its lane
    Given a first trace, coding-agent session, invite join or SSO join job used up its retries
    When the queue gives up on it
    Then the job is dead-lettered and the later facts of its lane are delivered

  @unit
  Scenario: A refused first trace, first coding-agent session or join is sent once by the retry
    Given Customer.io refuses the send of a first trace, a first coding-agent session or a join
    When the delivery runs
    Then it fails and gives back its claim
    And the queue's retry sends it once

  @unit
  Scenario: A sent first trace, first coding-agent session or join is not sent again
    Given Customer.io took a first trace, a first coding-agent session or a join
    When the same event is processed again, after the hour an unsent claim holds
    Then nothing more is sent

  @unit
  Scenario: A resent first trace, first coding-agent session or join is the same event to Customer.io
    Given Customer.io took the track of a first trace, a first coding-agent session or a join but its reply timed out
    When the queue retries the delivery
    Then the track carries the same fixed messageId both times, which Customer.io deduplicates

  @unit
  Scenario: A permanently refused first trace, first coding-agent session or join is not retried
    Given Customer.io answers 400 to a first trace, a first coding-agent session or a join
    When the delivery runs
    Then it does not fail, its claim is given back, and a later delivery of the same event sends it

  @unit
  Scenario: A first trace, first coding-agent session or join whose send never finished is sent after the hour
    Given a delivery claimed a first trace, a first coding-agent session or a join and died before Customer.io answered
    When the same event is delivered again after the hour
    Then it is sent, as its claim was held short until the send went

  @unit
  Scenario: A failed first trace send still tells the organization's members
    Given a project of an organization with members has its first trace
    When Customer.io takes the members' identify but fails the first trace's own send
    Then the members are told has_traces once, though the delivery fails and is retried
