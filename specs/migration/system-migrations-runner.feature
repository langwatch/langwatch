# The generic system-migrations runner: cohorts, enrollment, passes, claims,
# rollback and the operator surfaces. What any one migration does when it runs
# lives in that migration's own spec — for the authz migration,
# specs/migration/authz-grants-rollout.feature.

@migration @runner
Feature: Running system migrations across organizations
  As a LangWatch operator
  I want migrations to run organization by organization, paced while a rollout
  is happening and automatic once it is finished, claimed by one process at a
  time and reversible without a deploy
  So that a platform-wide change lands gradually, reaches every organization
  in the end including the ones created since, and any organization can be
  taken back off it the moment something looks wrong

  Background:
    Given a registered system migration
    And an organization "org_acme"

  @unit
  Scenario: A project-rooted migration keeps enrollment and execution axes distinct
    Given an explicitly configured project-rooted migration
    And project "project_one" belongs to enrolled organization "org_acme"
    When the migration pass reaches that project
    Then organization enrollment decides admission
    And the migration receives "project_one" as its tenant identifier
    And its persisted checkpoint is keyed by "project_one"

  # ═══ Passes and claims ════════════════════════════════════════════════

  @unit
  Scenario: A pass migrates several organizations at once
    Given several organizations awaiting migration
    When a pass runs
    Then more than one organization is migrated in the same pass

  @integration
  Scenario: Each organization is claimed by one process at a time
    Given two processes running a pass
    When both reach "org_acme"
    Then one migrates it and the other leaves it alone

  @unit
  Scenario: The pass keeps its claim while one large organization migrates
    Given "org_acme" takes longer to migrate than the claim's lease
    When the pass is still working on it
    Then the claim is renewed rather than expiring mid-migration

  # On the worker every pass runs on a queue list of its own and is paced by default (Alex,
  # 2026-10-12): a migration that declares no limit waits at 5,000 of its own jobs, so its
  # fan-out never buries live work. One that queues nothing pays only the cheap check.
  @unit
  Scenario: A migration that declares no pacing limit is paced by default on the worker
    Given a migration that declares no pacing limit, over many organizations
    And each organization's commands fan out into many jobs
    When a worker's pass runs it on a queue list of its own
    Then no more than the default limit plus a page of organizations' jobs are ever outstanding
    And every organization is finalized

  @unit
  Scenario: A migration can wait for queue room inside one organization
    Given a migration that sends its commands in pages
    When a worker's pass runs it on a queue list of its own
    Then each wait it asks for between pages holds at the pass's own limit

  @unit
  Scenario: An organization that fails mid-migration is parked and retried
    Given the migration throws for "org_acme"
    When the pass finishes
    Then "org_acme" is parked rather than failing the pass
    And a later pass attempts it again

  @unit
  Scenario: A finalized organization is never processed again
    Given "org_acme" is finalized
    When a later pass runs
    Then it is skipped

  # ═══ Who a pass visits at all ═════════════════════════════════════════
  # Being skipped is not free. A skip is a claim taken, a state row read per
  # migration and a claim released, and a fleet whose tenants have almost all
  # finished pays that for every one of them on every pass, on every replica,
  # before any of them may serve. A tenant that has finished EVERY migration a
  # pass would drive over it has nothing left to do ever, so the pass does not
  # enumerate it — while anything short of that is enumerated exactly as
  # before, and what then happens to it is still the runner's decision.

  @integration
  Scenario: A tenant that has finished every migration a pass drives is not visited again
    Given "org_acme" is finalized for every migration the pass drives
    When a pass runs
    Then it is not visited at all

  @integration
  Scenario: A tenant with one of a pass's migrations still to finish is visited
    Given "org_acme" is finalized for one migration and parked for another
    When a pass runs
    Then it is visited

  @integration
  Scenario: A tenant no pass has ever touched is visited
    Given "org_acme" has no record for any migration
    When a pass runs
    Then it is visited

  @integration
  Scenario: A tenant an operator rolled back is not visited again
    Given "org_acme" is rolled back for every migration the pass drives
    When a pass runs
    Then it is not visited at all

  # An organization without a project has nothing to migrate, so it finishes. A
  # project it gets later can hold work those steps never saw, so a step that
  # declares reopensForNewProject is opened again for it. A record that says it
  # looked at a project is never opened again, and one that is not opened is
  # not written. Only projects the steps look at count: live ones, and not the
  # internal governance project.

  @integration
  Scenario: An organization that finished before its first project is opened again
    Given "org_acme" finished a step that reopens for a new project weeks ago, with no project
    When it gets a project, and a pass runs
    Then its record is pending and it is visited

  @integration
  Scenario: An organization with only archived projects is never opened again
    Given "org_acme" finished without a live project, its report counting none or stored before reports counted them
    And it has only archived projects and the internal governance project, created after it finished
    When two passes run
    Then its record stays finished and is not written

  @integration
  Scenario: A project archived after the move does not open its organization again
    Given "org_acme" was opened again for a project
    And that project was archived after it was moved, or before the step ran
    When two passes run
    Then its record stays finished

  @integration
  Scenario: A pass between creating an organization and its first project does not finish it for good
    Given a pass finished "org_acme" moments after it was created, before its first project
    When its first project is created and the next pass runs
    Then its record is pending and it is visited

  @integration
  Scenario: An organization is opened again once
    Given "org_acme" was opened again, and finished with its project looked at
    When the next pass runs
    Then its record stays finished and is not written

  @integration
  Scenario: A record stored before reports counted projects is opened by a project created since
    Given "org_acme" finished on an earlier release, whose report does not count projects
    When a pass runs
    Then it is opened only if a live project was created after it finished, or in the minute before

  @integration
  Scenario: Only finished records of the steps that ask for it are opened again
    Given "org_acme" got its first project after it was rolled back, held for a person or finished for a step that does not reopen
    When a pass runs
    Then none of those records changes

  @unit
  Scenario: A pass opens the steps that reopen for a new project before it walks organizations
    Given one step that reopens for a new project and one that does not, both finished for "org_acme"
    When a pass runs after its first project
    Then only the first one runs for "org_acme" again
    And a pass that cannot open them still drives the other organizations

  @unit
  Scenario: A step that waits for an older image opens nothing yet
    Given a step that reopens for a new project and needs old writers gone
    When a pass runs while an older image is live
    Then no record of it is opened

  @integration
  Scenario: An operator's pin written during a pass stands
    Given "org_acme" is migrated and a pass is about to finalize it
    When an operator pins it rolled back in the same moment
    Then the pass's write is refused
    And "org_acme" stays rolled back with the operator's report
    # The pin is the only brake the design has. The pass's write waits on the
    # pin's row lock and re-reads the status as the pin left it, rather than
    # deciding on the row as it read it before the wait.

  @unit
  Scenario: A pass with no migrations to drive visits nobody
    Given an installation that runs none of the registered migrations
    When a pass runs
    Then no tenant is enumerated

  @unit
  Scenario: A migration that declares its own tenants keeps them
    Given a migration that declares its own candidate tenants
    And another migration driven over every tenant
    When a pass runs
    Then the declaring migration is driven over the tenants it declared
    And the other is driven over the tenants with work left for it

  @unit
  Scenario: A tenant whose every migration is finished takes no claim
    Given a page of tenants that have finished every migration the pass drives
    When a pass runs over a source that still lists them
    Then their state is read once per migration for the whole page
    And no claim is taken or released for any of them

  @unit
  Scenario: Asking whether a migration has unfinished tenants reads a page at a time
    Given a thousand tenants that have finished a migration
    When the runner is asked whether any eligible tenant is unfinished
    Then it reads the tenants' state once per page, never once per tenant

  @unit
  Scenario: A project's organization is read once per page of projects for the cohort
    Given a project-axis cohort paced by organization enrollment
    When a page of projects is asked about several migrations
    Then the projects' organizations are read in one query for the page

  @unit
  Scenario: A pass may ask which tenants have work left across the whole installation
    Given the question a tenant source asks is the tenant list itself
    When the multitenancy guard reads it
    Then it is admitted rather than refusing the pass

  # ═══ Converging ═══════════════════════════════════════════════════════
  # One pass is never enough on its own: a pass cannot observe its own
  # events, so an organization it adopts reads as held and only a LATER pass
  # finalizes it. Passes therefore run in bounded runs, on the worker and once
  # in the preparation step. A run never gates a boot (plan §6.8, Alex Q7): a
  # held or parked tenant stays on its legacy path and nothing waits on it.
  #
  # A run stops on NO PROGRESS, never on "everything is terminal": a held
  # organization is re-proved on every pass and may legitimately never reach
  # a terminal state, so waiting for terminal would never stop.

  @unit
  Scenario: The runner drives passes until nothing advances
    When a run of passes starts
    Then passes run one after another while each one advances an organization
    And the first pass that advances nothing ends the run
    And nothing waits for that run before serving

  # The worker's pass is a run too, so a kick or re-drive does not stop at one
  # pass while the fleet still moves. A tenant a run newly holds is often
  # waiting on a fold the run itself started, so the next pass comes within a
  # minute instead of the hourly re-drive (Alex, 2026-10-11, 2026-10-13).
  @unit
  Scenario: A worker's pass keeps running while a pass still advances something
    When the worker runs a pass and that pass advances an organization
    Then another pass follows after a short gap
    And the first pass that advances nothing ends the run

  @unit
  Scenario: A run that newly holds a tenant leaves the pass pending
    When the worker's run advances a tenant and ends with a tenant held
    Then the run tells the scheduled process that a pass is pending

  @unit
  Scenario: A tenant held while its queued work drains is pending
    When a run ends with a tenant held because its queued work has not drained
    Then the run tells the scheduled process that a pass is pending

  @unit
  Scenario: Tenants that wait on an operator are never pending
    When a run advanced nothing and ends with tenants held or parked
    Then it tells the scheduled process nothing
    And the short cadence ends

  @unit
  Scenario: A tenant held for queued work is pending however many tenants wait on a person
    Given many tenants wait on a person and one is held because its queued work has not drained
    When a run that advanced nothing ends
    Then the store is asked only for tenants held for queued work
    And the run tells the scheduled process that a pass is pending

  # The barrier's deadline is the one refusal a booting fleet cannot answer:
  # every replica runs this preflight before it starts consuming, so work it
  # queues drains only if some other process already serves that queue, and a
  # fleet booting together has none. Held work is not unsafe — a held tenant
  # already starts on the legacy path with its migration gate closed — so
  # giving up on the wait costs a later pass, never correctness; a failure is
  # a fault a later pass will not clear, and that half still refuses.
  @integration
  Scenario: Work the preflight itself failed or blocked refuses startup
    Given the preflight registered the groups its own work runs in
    When work in one of those groups fails or is blocked under the preflight
    Then startup is refused
    And a failed group is named in the refusal

  # A group's error marker has no expiry and is cleared only by a later success
  # on that same group, so a failure ordinary traffic left before the upgrade —
  # or one an earlier, crashed preflight left — would otherwise refuse every
  # boot that followed, on every replica, forever. A group already wedged when
  # the preflight adopted it was wedged under the previous release, and
  # refusing to start fixes none of it.
  @integration
  Scenario: A group wedged before the preflight does not refuse startup
    Given a group blocked with a failure from before the preflight adopted it
    When the preflight settles its pass
    Then that group neither holds the barrier open nor prevents startup
    And it stays blocked, reported for operator triage
    But a failure produced by the preflight's own work still prevents startup
    And the refusal names the groups it refuses for, not a count of them

  # The barrier's deadline is the one refusal a booting fleet cannot answer.
  # Every replica runs this preflight BEFORE it starts consuming, so work the
  # preflight queues drains only if some other process is already serving that
  # queue. On a fleet booting together there is none, and a claim whose worker
  # a previous crash-loop killed outlives it and blocks its group's head. Each
  # boot then queues more behind that head and refuses over it, which is what
  # keeps the consumer that would drain it from ever starting. Observed on the
  # identity backfill: one group, `active: 1` with no owner alive, `pending`
  # climbing 32 → 50 across boots, every replica crash-looping.
  #
  # Work that has not drained leaves its tenant HELD, and a held tenant already
  # starts on the legacy path with its migration gate closed. Waiting for the
  # drain is how a pass finalizes that tenant sooner, never how it stays safe —
  # so giving up on the wait costs a later pass, not correctness. Work that
  # actually FAILED is a different thing and still refuses: that is a fault a
  # later pass will not clear, and it is the half of this barrier worth keeping.
  @integration
  Scenario: Work that never drains leaves its tenants held rather than refusing startup
    Given the preflight's own work has not drained when the barrier's deadline passes
    And none of that work has failed or blocked
    When the barrier gives up waiting
    Then startup continues rather than refusing
    And the groups it stopped waiting for are named for operator triage
    And their tenants stay held, to be re-proved by a later pass
    But work that failed or blocked by the deadline still prevents startup

  # The barrier once looked at every target group in one Redis script. At cloud
  # scale (2,000 organisations, 200k users) that script held Redis for over a
  # minute and every other caller got BUSY. A large set is now looked at in
  # slices. Slices are not one atomic look, but a job a slice missed was queued
  # after its group was read, by work that was still running, and queueing it
  # registers its group: a look that saw a registration happen is not settled.
  @integration
  Scenario: The barrier looks at a large set of target groups in bounded slices
    Given a preflight whose 100,000 target groups hold outstanding work in some of them
    When the barrier looks at its targets
    Then no single Redis script call reads more than 500 of those groups
    And the totals it reports match the outstanding work across every group

  @integration
  Scenario: A look that ran beside a new registration does not settle the barrier
    Given the barrier is part-way through a sliced look at its target groups
    When work queued under the preflight registers its group
    Then that look reports that it ran beside a registration
    And the barrier does not settle on it

  @unit
  Scenario: Slices of a look add up to one look
    Given the replies of several slices of the barrier's look
    When they are added together
    Then every count is the sum across the slices
    And each list of named groups stops at the refusal's naming limit

  @unit
  Scenario: A recurring reconciliation does not loop forever
    Given a migration that reconciles on every pass and is re-proved held each time
    When a run of passes starts
    Then it is re-proved once and the run ends
    And being re-proved into the same state does not count as progress

  @unit
  Scenario: A held migration stays on the legacy path without preventing startup
    Given a migration remains held after its pass, with nothing advancing
    When a run of passes starts
    Then it is re-proved once and the run ends
    And being re-proved into the same state does not count as progress
    And its migration gate stays closed on the legacy path

  @unit
  Scenario: One tenant's parked migration does not stop the fleet starting
    Given one tenant's migration parks on an error
    When a run of passes starts
    Then the run still completes and nothing waits on that tenant
    And that tenant stays on its legacy path, served as it was before
    And the park is reported as an error against its tenant and migration

  @unit
  Scenario: Cancelling startup stops the loop between passes
    Given a run waiting between two passes
    When the run is cancelled
    Then no further pass starts

  # A pass now enumerates only the tenants with work left, so it may ask that
  # question of the whole installation — a walk no single tenant owns, which
  # the multitenancy guard has to admit or no process serves.
  # `lease.acquire` fails safe to false on contention AND on any Redis error,
  # and a tenant that cannot be claimed does no work — so a pass shut out of
  # the whole fleet reports exactly what a converged one reports. Reading that
  # as convergence would stop this process for its whole lifetime, and if the
  # pod actually holding the claims is then evicted, nothing drives the rest.
  @unit
  Scenario: A pass shut out by another process is not convergence
    Given any organization is claimed by another process
    When the pass advances nothing
    Then the run continues rather than stopping
    But an installation with no organizations at all is converged

  # Enumerating only the tenants with work left makes a handful the whole of a
  # settled fleet, and a few replicas booting together can genuinely hold every
  # one of them. "Shut out of everything" is therefore no longer proof of a
  # broken lease store, so the proof is named instead: a tenant this process
  # claimed is one the lease store answered for, because a claim fails safe to
  # "held" on every error.
  # Every replica runs this preflight, so a rolling deploy has a dozen of them
  # sweeping the same tenants at once and each reads the others' leases as
  # claims. If a claim a peer holds prevented convergence, none of them could
  # ever start: each would be waiting on peers who are waiting on it. So a
  # process that has finished its OWN work starts, and leaves what it could
  # not claim to the peer already driving it — the same bargain a held or
  # parked tenant gets, and the re-drive cadence covers a peer that dies.
  #
  # Only PARTIAL contention counts. Being shut out of the whole fleet is what
  # an unreachable Redis looks like too, and a process that learned nothing
  # about any tenant has no grounds to call anything settled.
  @unit
  Scenario: A peer's claims do not keep this process from starting
    Given passes that advance nothing while a peer holds some of the fleet
    When the same shape repeats pass after pass
    Then the run ends
    And no further pass waits on the peer

  # A pass now enumerates only the tenants with work left, so on a settled
  # fleet that is a handful and a dozen replicas booting together can hold
  # every one of them. "Shut out of everything" is therefore no longer proof
  # of a broken lease store, and the proof has to be named instead: a tenant
  # this process claimed is one Redis answered for, because a claim fails safe
  # to "held" on every error.
  @unit
  Scenario: A shut-out from the last remaining tenants settles once a claim has been granted
    Given an earlier pass claimed a tenant of its own
    When every later pass finds the few remaining tenants held by a peer
    Then the loop stops rather than running to the cap
    Then the run ends

  @unit
  Scenario: A process never granted a claim keeps trying rather than settling
    Given no pass has ever been granted a claim
    When every pass finds every tenant held
    Then the loop keeps running to the cap
    And it stops there without calling the fleet settled

  @unit
  Scenario: A momentary overlap with a peer is still waited out
    Given one pass that advances nothing while a peer holds part of the fleet
    When the next pass reads every tenant and still advances nothing
    Then that pass is what ends the run

  @unit
  Scenario: A loop that never settles stops at the cap without claiming success
    Given passes that report progress every time
    When the maximum number of passes is reached
    Then the run stops
    And it says how many passes it gave up after, and that the fleet did not settle
    And nothing is refused: the worker's later passes carry on

  # Main drove this loop in the background of every worker boot, so how fast a
  # fleet converged was a function of the deploy cadence. It is an ordered step
  # of the boot chain now — a task the image runs before the process starts.
  @unit
  Scenario: The boot chain drives the migrations to convergence before the process starts
    Given the boot chain runs the system-migrations pass task
    When the fleet stops advancing
    Then the task returns and the boot chain continues to the process it was going to start
    And a pass that fails outright ends the task without failing the boot chain
    And a run that stops at the cap ends the task without failing the boot chain

  @unit
  Scenario: A failed pass ends the run without preventing startup
    Given a pass that fails outright
    When the run reaches it
    Then the run stops rather than retrying immediately
    And nothing waits on it
    And a later run retries the pass

  # ═══ Held tenants ═════════════════════════════════════════════════════
  # A held tenant never gates anything (plan §6.8, Alex Q7). It stays on its
  # legacy path, and its record says why it is held and since when.

  @unit
  Scenario: A held tenant records why it is held
    Given a migration whose own proof disagrees for "org_acme"
    When a pass runs
    Then "org_acme" is held with reason "proof"

  @unit
  Scenario: A held tenant records the moment it became held
    Given a migration whose own proof disagrees for "org_acme"
    When a pass runs at a known moment
    Then "org_acme" is held since that moment

  @unit
  Scenario: Re-proving a held tenant keeps the moment it was first held
    Given "org_acme" has been held since an earlier pass
    When a later pass re-proves it held
    Then the moment it was first held is unchanged

  # Failed is worked out on read, never stored (Alex, 2026-10-09).
  @unit
  Scenario: A tenant held past the threshold reads as failed
    Given "org_acme" has been held for longer than the held threshold
    When its record is read
    Then it reads as failed

  @unit
  Scenario: A tenant held within the threshold does not read as failed
    Given "org_acme" was held moments ago
    When its record is read
    Then it does not read as failed

  @unit
  Scenario: A tenant waiting on a person never reads as failed
    Given "org_acme" has waited on a person for longer than the held threshold
    When its record is read
    Then it does not read as failed

  @unit
  Scenario: A paced pass leaves undrained queue work to the next pass but fails on a tenant fault
    Given a paced migration whose pass runs on a queue list of its own
    When the list's queue work stops draining
    Then the pass completes and leaves the remaining tenants to the next pass
    But when reading the next page of tenants fails
    Then the pass fails with that error

  @unit
  Scenario: A tenant whose queued work has not drained is held as pending
    Given a migration whose work for "org_acme" is queued but not drained
    When a pass runs
    Then "org_acme" is held with reason "pending"

  # A hold no pass can move: the user proves the account, or an operator lifts a pin (2026-10-21).
  @unit
  Scenario: A tenant waiting on a person is held with reason person and counts as finished
    Given a migration that holds "org_acme" until a person acts
    When a pass runs
    Then "org_acme" is held with reason "person"
    And the migration has no unfinished tenant

  @unit
  Scenario: A tenant held because its proof disagreed still leaves the migration unfinished
    Given a migration whose own proof disagrees for "org_acme"
    When a pass runs
    Then the migration still has an unfinished tenant

  @unit
  Scenario: A tenant still waiting on a person is logged at info, not warn
    Given "org_acme" has waited on a person since an earlier pass
    When a later pass still holds it on the person
    Then the hold is logged at info

  # A first hold is usually a projection still folding under the upgrade's
  # drain; the next pass re-proves it. A hold that persists is a debug line: every pass repeats it and the record already says why.
  @unit
  Scenario: A first hold is logged at info and a hold that persists at debug
    Given a migration whose own proof disagrees for "org_acme"
    When a pass holds it for the first time
    Then the hold is logged at info
    And when a later pass still holds it, the hold is logged at debug

  @unit
  Scenario: A tenant that leaves held drops its reason
    Given "org_acme" is held
    When a later pass finalizes it
    Then its record carries no held reason

  # A step whose `migrated` is its steady state never finalizes by design (Alex, 2026-10-12).
  @unit
  Scenario: A step that never finalizes by design keeps its tenants settled, not held
    Given a migration declaring migratedIsSteady that reports "org_acme" migrated
    When a pass records it
    Then its record carries no held reason and no held-since moment
    And the migration has no unfinished tenant

  @unit
  Scenario: A steady step's outcome that names a held reason is still a hold
    Given a migration declaring migratedIsSteady that reports "org_acme" migrated, held "pending"
    When a pass records it
    Then its record is held "pending" with a held-since moment
    And the migration has an unfinished tenant

  @unit
  Scenario: A steady step's tenant held for a person settles the step
    Given a migration declaring migratedIsSteady that reports "org_acme" migrated, held "person"
    When a pass records it
    Then its record is held "person"
    And the migration has no unfinished tenant

  @unit
  Scenario: A steady step's settled tenant is re-checked by the next pass
    Given a migration declaring migratedIsSteady that reported "org_acme" migrated with no hold
    When the next pass runs
    Then the migration is asked about "org_acme" again

  # ═══ Re-driving after startup ═════════════════════════════════════════
  # The preflight converges once and then stops. Every stored status but
  # `finalized` and `rolled_back` is re-entrant, so a tenant that parks an
  # hour into a worker's life heals on the very next pass — except that on a
  # fleet which stays up there WAS no next pass, only the next deploy or an
  # operator clicking "run a pass". So a worker carries a cadence of its own,
  # driving the same pass the preflight and that click drive. It converges on
  # nothing and reads no progress count, so a tenant that parks again every
  # time costs one attempt per cadence and wedges nothing.

  @unit
  Scenario: A worker re-drives a parked tenant without being asked
    Given a tenant parked after startup had already finished
    When the worker's re-drive cadence comes round
    Then a pass runs and attempts that tenant again
    And a tenant that parks again is simply attempted again next time

  @unit
  Scenario: A recurring reconciliation keeps running on a long-lived worker
    Given a migration whose held outcome is recurring reconciliation
    When the worker's re-drive cadence comes round
    Then its tenants are re-proved again

  @unit
  Scenario: A fleet with nothing to re-drive does not sweep
    Given every tenant is finalized or pinned to its legacy path
    When the worker's re-drive cadence comes round
    Then the stored state is asked whether anything could still move
    And no pass runs

  # A person's hold settles its step but may still move once the person acts (2026-10-21).
  @unit
  Scenario: A tenant waiting on a person still wakes the re-drive
    Given a step whose only held tenant waits on a person
    When the worker asks whether a pass could still move a tenant
    Then it answers yes, so the tenant moves once the person acts

  @unit
  Scenario: A first project wakes the re-drive when nothing else waits
    Given every tenant is finalized, and "org_acme" finished a step that reopens for a new project before its first project
    When the worker asks whether a pass could still move a tenant
    Then it answers yes, and the pass runs that step for "org_acme"
    And it answers no once the step looked at the project
    And it answers no when the records cannot be read, and asks again at the next re-drive

  # A steady step's settled tenant may move once its condition clears; this costs a
  # steady step such as identity:secret-heal one pass an hour (ADR-274).
  @unit
  Scenario: A steady step's settled tenant wakes the re-drive
    Given a step whose only unfinalized tenant is migrated with no hold
    When the worker asks whether a pass could still move a tenant
    Then it answers yes, so the tenant moves once its condition clears

  @unit
  Scenario: Only a worker re-drives
    Given a process that does not run the worker stack
    When it starts
    Then it never drives a migration pass of its own

  @unit
  Scenario: A re-drive that fails does not end the cadence
    Given a pass that fails outright after startup
    When the cadence comes round again
    Then another pass is attempted

  @unit
  Scenario: The hourly re-drive runs as a scheduled process once across the fleet
    Given several workers are running
    When the scheduled process comes round
    Then it wakes on one of them
    And it asks for exactly one re-drive pass for that wake

  @unit
  Scenario: A pending pass runs on each short wake
    Given the last pass left a tenant pending
    When the scheduled process wakes
    Then the wake is due and asks for a pass
    And the pending flag is cleared until a pass says it again

  @unit
  Scenario: A fleet with nothing pending re-drives hourly
    Given the last pass left nothing pending
    When the scheduled process wakes within the hour
    Then the wake is not due
    And an hour after the last pass the wake is due

  @unit
  Scenario: Pending work speeds the cadence up again
    Given the scheduled process was idle between hourly passes
    When a pass leaves a tenant pending
    Then the next wake is due, a minute on rather than an hour on

  @unit
  Scenario: The first wake in a state runs a pass
    Given no pass has been requested in the process's state
    When the scheduled process wakes
    Then the wake is due

  @unit
  Scenario: An operator's kick runs at once and the pass's pending request only flags
    When an operator kicks a pass
    Then it asks for a pass at once
    And a pending request from the scheduled process asks for none but flags the next wake

  @unit
  Scenario: A pass whose worker died is taken again within one short lease
    Given a pass running on a worker
    When that worker dies mid-pass
    Then another worker takes the pass within the outbox's short lease, not an hour later
    And a pass that runs for an hour keeps its lease while it runs

  # D04 records the configured legacy route WITHOUT treating the old domain
  # string as ownership evidence, which is what let it join the shared
  # registry: existing sign-in stays compatible, while activation, linking and
  # new-person trust still demand qualified proof. The registry is shared by
  # the prestart, ordinary, targeted and enrollment paths, so declaring it here
  # declares it for all four.
  #
  # This scenario used to say the opposite — that D04 stayed out of the
  # registry until a later change — and it went on saying it after the
  # registration landed. The test bound to it had been updated to assert the
  # registration, so the pair read green while the words asserted the reverse.
  @unit
  Scenario: The D04 connection grandfather migration is declared in the shared registry
    Given an organization has a staff-configured legacy SSO domain
    When a worker collects identity's declared steps
    Then identity:connection-grandfather is declared beside identity's other tenant steps
    And the legacy SSO route is recorded without being treated as proof of ownership

  # ═══ Automatic enrollment ═════════════════════════════════════════════
  # Enrollment paces a rollout while it is happening. A finished rollout has
  # the opposite problem: every organization created since must migrate too,
  # and nothing should depend on an operator remembering to enroll it. A
  # migration says which of the two it is, once, in its own declaration — so
  # a migration mid-rollout and a migration that has finished one can coexist
  # on the same installation.

  @unit
  Scenario: A migration can declare that every organization is in its cohort
    Given a cloud installation
    And a migration declared enrolled automatically
    When a pass computes its cohort
    Then an organization nobody enrolled is in it

  @unit
  Scenario: An organization nobody enrolled migrates for an automatically enrolled migration
    Given a cloud installation
    And a migration declared enrolled automatically
    And an organization created after the rollout finished
    When a pass runs
    Then that organization is migrated

  @unit
  Scenario: An organization that finished one step still gets a step added later
    Given a cloud installation
    And organizations that finished one automatically enrolled step
    And a later release that adds another one
    When a pass runs
    Then the later step runs for each of them, with no organization enrolled
    And the finished step does not run for them again

  # A dedicated data plane is not a reason to leave an organization out on
  # this axis: these migrations are rooted in the ORGANIZATION, and an
  # organization-rooted append is placed on that organization's own instance
  # by the routing. Leaving them out would strand exactly those customers on
  # their legacy path forever.
  #
  # The user-rooted axis says the same thing now, and briefly did not. A user
  # tenant could not be placed at all, so that axis excluded private-dataplane
  # members rather than write somewhere wrong. It can be placed now — user
  # data lands on the shared instance, whoever the person belongs to, because
  # what those events record is how somebody signs in rather than any
  # organization's data (specs/private-dataplane/clickhouse-routing.feature).
  # So neither axis holds anyone back for having a dedicated data plane.
  @unit
  Scenario: An automatic cohort includes a private-dataplane organization
    Given a migration declared enrolled automatically
    And an organization with a dedicated data plane exists
    When a pass computes its cohort
    Then that organization is in it

  @unit
  Scenario: Enrolling an organization for an automatically enrolled migration is refused
    Given a migration declared enrolled automatically
    When an operator enrols an organization for it
    Then the action is refused
    And no enrollment row is written

  @unit
  Scenario: Withdrawing from an automatically enrolled migration is refused
    Given a migration declared enrolled automatically
    When an operator withdraws an organization from it
    Then the action is refused
    And nothing is paused

  @unit
  Scenario: A targeted run needs no enrollment for an automatically enrolled migration
    Given a migration declared enrolled automatically
    And an organization no enrollment row names
    When an operator targets it
    Then the migration runs for that organization

  @unit
  Scenario: The tenant migrations tab is told there is nothing to enroll
    Given a migration declared enrolled automatically
    When the tenant migrations tab reads that migration
    Then it is told every organization runs it
    And it is offered no enrollment count

  # ═══ Enrollment ═══════════════════════════════════════════════════════
  # What paces a migration that has not declared itself automatic.

  @unit
  Scenario: Enrollment alone decides which organizations migrate
    Given "org_acme" is enrolled and another organization is not
    When a pass runs
    Then "org_acme" is migrated and the other is left alone

  @unit
  Scenario: Cloud rollout processes only enrolled organizations
    Given a cloud installation
    When a pass runs
    Then only enrolled organizations are attempted

  @unit
  Scenario: Enrolling an organization takes effect on the next pass
    When an operator enrols "org_acme"
    Then the next pass migrates it

  @unit
  Scenario: Each migration is enrolled separately and paces independently
    Given two registered migrations
    When "org_acme" is enrolled for one of them
    Then only that migration processes it
    And the other migration's pacing is unaffected

  @unit
  Scenario: Enrolling an organization twice is refused
    Given "org_acme" is already enrolled
    When an operator enrols it again
    Then the action is refused

  @unit
  Scenario: Enrolling an organization that does not exist is refused
    When an operator enrols an organization id that matches nothing
    Then the action is refused

  @unit
  Scenario: Enrolling for a migration that does not exist is refused
    When an operator enrols "org_acme" for an unregistered migration
    Then the action is refused

  @unit
  Scenario: Withdrawing an organization that is not enrolled is refused
    Given "org_acme" is not enrolled
    When an operator withdraws it
    Then the action is refused

  # ═══ Cohorts ══════════════════════════════════════════════════════════

  @unit
  Scenario: An operator enrolls a sampled cohort in one action
    When an operator asks for a cohort of a given size
    Then that many eligible organizations are enrolled in one action

  @unit
  Scenario: A cohort samples only organizations not already enrolled
    Given some organizations are already enrolled
    When a cohort is sampled
    Then none of the already-enrolled organizations are drawn again

  @unit
  Scenario: A cohort leaves out an enterprise organization by default
    Given an enterprise organization exists
    When a cohort is sampled
    Then the enterprise organization is not drawn

  @unit
  Scenario: A cohort leaves out a private-dataplane organization by default
    Given an organization with a dedicated data plane exists
    When a cohort is sampled
    Then that organization is not drawn

  # Finishing a proven rollout means taking the held-back organizations over
  # too, and the single-organization enroll never applied either exclusion —
  # so the only thing the default was buying was an operator enrolling them
  # one id at a time.
  @unit
  Scenario: An operator can draw enterprise organizations into a cohort
    Given an enterprise organization exists
    When a cohort is sampled with enterprise organizations included
    Then the enterprise organization can be drawn

  @unit
  Scenario: An operator can draw private-dataplane organizations into a cohort
    Given an organization with a dedicated data plane exists
    When a cohort is sampled with dedicated-data-plane organizations included
    Then that organization can be drawn

  # Two switches, not one: an enterprise organization is a commercial risk and
  # a private-dataplane organization keeps its events in a ClickHouse instance
  # of its own. Lifting one must never lift the other.
  @unit
  Scenario: Including one held-back class does not include the other
    Given an enterprise organization and a dedicated-data-plane organization exist
    When a cohort is sampled with only enterprise organizations included
    Then the enterprise organization can be drawn
    And the dedicated-data-plane organization is not drawn

  @unit
  Scenario: A widened cohort says so in the audit trail
    When a cohort is sampled with a held-back class included
    Then each enrolled organization's audit row records which classes were included

  @unit
  Scenario: A later step's cohort samples only organizations enrolled for the step before it
    Given a migration with ordered steps
    When a cohort is sampled for a later step
    Then only organizations enrolled for the preceding step are drawn

  @unit
  Scenario: A cohort larger than the eligible pool enrolls the whole pool
    Given fewer eligible organizations than the requested cohort size
    When the cohort is sampled
    Then every eligible organization is enrolled
    And the action does not fail

  @integration
  Scenario: A cutover cohort takes the typed confirmation
    When an operator enrolls a cutover cohort
    Then a typed confirmation is required first

  # ═══ Self-hosted installations ════════════════════════════════════════
  # Cloud decides WHO by the migration's cohort; self-hosted decides WHETHER
  # by the migration declaring itself released for self-hosting. Two axes,
  # two declarations, and self-hosted never reads the cohort one. Enrolment is
  # therefore cloud only: the self-hosted console offers no enrol, cohort or
  # withdraw (modules/ops/specs/upgrades.feature).

  @unit
  Scenario: Enrollment does not apply to self-hosted installations
    Given a self-hosted installation
    When a pass runs
    Then organizations are processed without consulting enrollment

  @integration
  Scenario: A self-hosted installation migrates every organization
    Given a self-hosted installation
    When a pass runs
    Then every organization is migrated without enrollment

  @unit
  Scenario: A migration not yet released for self-hosting never runs there
    Given a self-hosted installation
    And a migration not declared released for self-hosting
    When a pass runs
    Then that migration processes nothing

  @unit
  Scenario: A release that turns a migration on for self-hosting makes it run on the next pass
    Given a self-hosted installation
    When a release declares the migration released for self-hosting
    Then the next pass runs it

  @unit
  Scenario: Cloud rollout is unaffected by the self-hosted release declaration
    Given a cloud installation
    And a migration not declared released for self-hosting
    When a pass runs
    Then the organizations in its cohort are still processed

  @unit
  Scenario: Self-hosted installations run the preparation work but not the cutover yet
    Given a self-hosted installation
    When a pass runs
    Then the migration's preparation work runs
    And no organization is cut over

  # ═══ Rollback ═════════════════════════════════════════════════════════

  @unit
  Scenario: An operator rolls a finalized organization back to its legacy path
    Given "org_acme" is finalized
    When an operator rolls it back
    Then "org_acme" answers from its legacy path again

  @unit
  Scenario: An operator rolls a migrated organization back to its legacy path
    Given "org_acme" is migrated
    When an operator rolls it back
    Then "org_acme" answers from its legacy path again

  # The pin is the ONLY runtime lever an automatically enrolled migration has -
  # there is no enrollment to withdraw - so it has to be placeable whatever
  # state the organization is in, including states that never touched the
  # ledger. What varies is whether the migration's rollback EFFECT runs.
  @unit
  Scenario: An operator stops a rollout for an organization that keeps erroring
    Given "org_acme" parks on every pass
    When an operator rolls it back
    Then the pin is recorded and later passes leave it alone
    And no rollback effect runs, because it never cut over

  @unit
  Scenario: An operator holds an organization out of a rollout before it is reached
    Given the migration has never processed "org_acme"
    When an operator rolls it back
    Then the pin is recorded and no pass ever processes it
    And no rollback effect runs, because it never cut over

  @unit
  Scenario: Rolling back a cutover takes effect without a deploy, even with the queue stopped
    Given the queue is stopped
    When an operator rolls "org_acme" back
    Then the rollback lands immediately
    And no deploy or restart is needed

  @unit
  Scenario: A pass in flight cannot overwrite an operator's rollback
    Given an operator rolled "org_acme" back while a pass held it
    When the pass writes its outcome
    Then the rollback stands

  # ═══ Operator surfaces ════════════════════════════════════════════════

  @unit
  Scenario: Each migration presents a title and a description, in running order
    When an operator opens the tenant migrations tab
    Then every registered migration is listed with a title and a description
    And they appear in the order they run

  @unit
  Scenario: The page shows how many organizations each migration could still enroll
    When an operator opens the tenant migrations tab
    Then each migration shows how many eligible organizations remain

  @integration
  Scenario: An operator finds an organization by name to act on it
    When an operator searches for "acme"
    Then matching organizations are offered

  @integration
  Scenario: An operator runs the migration for one organization now
    When an operator targets "org_acme"
    Then it is migrated immediately

  @integration
  Scenario: A targeted cutover run takes the typed confirmation
    When an operator targets "org_acme" for a cutover
    Then a typed confirmation is required first

  @unit
  Scenario: A targeted run for an organization that is not enrolled is refused
    Given "org_acme" is not enrolled
    When an operator targets it
    Then the action is refused

  @unit
  Scenario: A targeted run while a pass is already running is refused
    Given a pass is already running
    When an operator targets "org_acme"
    Then the action is refused

  @unit
  Scenario: One contended member does not discard a user-rooted run's outcome
    Given a user-rooted migration whose tenants are "org_acme"'s members
    And one member is claimed by another pass while the rest finalize
    When an operator targets "org_acme"
    Then the run reports the organization rather than refusing outright
    And the contended member keeps the organization on the operator's list

  @unit
  Scenario: A targeted run that only waited says so, rather than reporting a held organization
    Given a targeted run that spent its time waiting on a claim
    When the run reports
    Then it says it waited
    And it does not report "org_acme" as held

  @unit
  Scenario: The tenant migrations tab lists every registered migration when served by the api role
    Given the api role serves the tenant migrations tab
    And identity registers an organization-rooted and a user-rooted migration
    When an operator opens the tenant migrations tab
    Then both migrations are listed, organization-rooted first, with their rollups

  @unit
  Scenario: A migration registered by a peer module appears on the page with its title and description
    Given a peer module registers a migration with its own title and description
    When an operator opens the tenant migrations tab
    Then the migration is listed with that title and description

  # Authz and identity declare their tenant steps (Alex, 2026-10-12); ops lists them in installation
  # order, authz first as on main, and never imports either process package.
  @unit
  Scenario: The authorization engine answers the migration it registers
    Given a process that installed authz
    When ops collects the declared tenant steps
    Then authz declares the grant import as the authz:engine step

  @unit
  Scenario: An authorization app composed without its migration refuses to answer one
    Given an authz app composed from already-built services
    When its engine migration is asked for
    Then it refuses by name rather than declaring an empty step

  @unit
  Scenario: The authorization engine's migration runs ahead of identity's, as on main
    Given authz declares authz:engine and identity declares its SSO steps
    When an operator opens the tenant migrations tab
    Then authz:engine is listed first and identity's steps after it

  # The exclusion list is the ClickHouse member's own routing table, parsed once at boot from the
  # CLICKHOUSE_URL__* family (ARCHITECTURE §7), never a second declaration of it.
  @unit
  Scenario: A cohort's private-dataplane exclusion is the ClickHouse member's routing table
    Given the ClickHouse member routes "org_private" to a private endpoint
    When a cohort is sampled without dedicated-data-plane organizations
    Then the pool is asked to leave "org_private" out

  @unit
  Scenario: A cohort on a deployment with no private data planes excludes nobody
    Given the ClickHouse member routes no organization privately
    When a cohort is sampled
    Then the whole pool is sampled rather than the request being refused

  @unit
  Scenario: Kicking a pass from the page runs one pass on a worker
    When an operator asks for a pass now
    Then the request is recorded under the operator
    And a worker runs one pass for it without first asking whether anything could move

  # Main's kick was fire-and-forget and never failed the page: a kick that cannot be sent is
  # logged, and the hourly re-drive still runs the pass (Alex, 2026-09-28).
  @unit
  Scenario: A kick in a process that never connected the pass command still answers started
    Given a process that never connected the system migration pass command
    When an operator asks for a pass now
    Then the page is told the pass started
    And nothing is sent

  @unit
  Scenario: A kick whose send fails still answers started
    Given the system migration pass command refuses the send
    When an operator asks for a pass now
    Then the page is told the pass started
    And the failure is logged rather than answered
