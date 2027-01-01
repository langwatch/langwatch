# ADR-209: Suspend an abusive account in one step, undo it in one step

**Date:** 2026-11-28

**Status:** Accepted

> One line: **one operation** (`AccountSuspensionApi.suspend`) switches a person off, ends every
> credential they hold and stops what runs in organizations only they belong to; a platform
> operator runs it from Ops with their **passkey**, an operator's **agent** runs it only after
> that operator approves the request with their passkey (ADR-202), and **unsuspend** gives back
> sign-in, never the credentials.

## Context

- Staff stop an abusive account today with a hand script against the production stores: raw
  SQL over keys, virtual keys, the user, memberships, standing, sessions and triggers, Redis
  deletes for CLI tokens, and an AWS call per workflow runner. It skips every owner's rules,
  leaves no record of who did it or why, and has no undo.
- Every piece already has an owner: auth ends sessions and CLI tokens and retires the account
  (`AuthApi.deactivateUser`, which records user's fact that authz folds into its standing),
  organization disables a membership (`OrganizationApi.setMemberDisabled`), api-key revokes
  keys, gateway revokes virtual keys, automation turns triggers off and workflow owns the
  per-project runners (`modules/workflow/process/src/channels/aws.nlp-lambda-fleet.channel.ts`).
- ADR-202 already gives an operator's coding agent a passkey-approved, one-hour, IP-pinned way
  to act, and its module ADR-002 already runs a write (the organization copy) through it.
- An automatic abuse check is planned. It must call the same operation, not a copy of it.

## Decision

1. **A new module owns the operation.** `account-suspension` (subjects `account-suspension`)
   owns the `AccountSuspension` table and the one `AccountSuspensionApi`: `previewSuspension`,
   `suspend`, `unsuspend`, and the Ops page's `overview`, `decisionOptions` and `decide`. It changes nothing itself: each step calls the
   owner's `*Api`, and an owner without the operation gets it in its own contract and service.
2. **Steps, in this order, each idempotent.** Every step runs even when an earlier one failed,
   and its result is recorded on the row; the ones that stop spending come straight after the
   account.

   | #   | Step                                                                    | Owner and operation                                 |
   | --- | ----------------------------------------------------------------------- | --------------------------------------------------- |
   | 1   | Claim the suspension row (`suspending`), with the reason and who asked  | account-suspension repository                       |
   | 2   | Hold the account, so no other path reactivates it                       | `UserApi.setSuspensionHold`                         |
   | 3   | Retire the account: user switched off, every session and CLI token ends | `AuthApi.deactivateUser` (authz standing follows)   |
   | 4   | Revoke their own keys, and every key of sole-member organizations       | `ApiKeyApi.revokeForSuspension` (cause `suspended`) |
   | 5   | Revoke the virtual keys of sole-member organizations                    | `GatewayApi.revokeOrganizationVirtualKeys`          |
   | 6   | Stop those projects' workflow runners (reserved concurrency 0)          | `WorkflowApi.stopProjectRunners`                    |
   | 7   | Turn off the triggers of those projects                                 | `AutomationApi.deactivateProjectTriggers`           |
   | 8   | Record, then disable, each membership still enabled                     | repository, `OrganizationApi.setMemberDisabled`     |
   | 9   | Audit row, then the row is `active` with the counts (compare-and-set)   | `AuditLogApi.record`, the repository                |

3. **Sole-member organizations only.** An organization counts as the person's own when no other
   enabled membership of an account that still signs in is in it (a retired account kept as the
   last administrator does not count; past 25 other members it is shared without looking). Any other organization keeps its keys, virtual keys, triggers and
   runners; the answer lists it under `needsHuman` with its other members. The person's own
   membership there is still disabled and their own keys (`ApiKey.userId` is them) are still
   revoked. An abuser who shares an organization with a second account of theirs is caught by
   suspending that account too: the second run finds the organization sole and switches it off
   (decision 17 keeps that last membership).
4. **Idempotent by the row, prior state first.** At most one open suspension per person (a
   partial unique index on `userId` where `liftedAt` is null). The row records what it is about
   to change before the change: whether the account was already retired, and each membership it
   disables (a union over runs, never shrunk). A second `suspend` reruns every step on the same
   row; each owner skips what is already off, so the end state is the same and the rerun counts
   zero. Failed steps leave the row `suspending` with their names, logged as an error; the next
   run, from Ops or the agent, finishes it.
5. **Refusals before any change.** A platform operator cannot be suspended (remove the grant
   first), nor can the caller suspend themself. An unknown person is refused by name.
6. **Two doors, one operation.**
   - **Ops, a person:** `/ops/suspensions` on the `ops:manage` platform permission. The operator
     previews, types the reason, and signs with their passkey. The server issues the moment, and
     the WebAuthn challenge is the SHA-256 of the action, the person, the reason, the signed-in
     operator, the person's newest suspension id whether lifted or not (or none) and that moment.
     A signature is refused after 5 minutes. A first suspension or a lift changes the basis, so
     its signature applies once; a rerun of an open suspension leaves it unchanged, so the same
     signature may rerun it within those minutes, which changes nothing more (same end state).
   - **An agent:** a new staff access scope `account:suspend` (ADR-202) names the person
     (`subjectUserId`); the reason is the request's own. The approval page shows the account and
     the preview, the operator types the account's email, and the passkey signs the person. It is
     a platform scope: redeeming answers only an ops token. The `staff_access` door answers the new
     platform permission `opsSuspend:create` only for that scope.
     `POST /api/staff-access/ops/suspensions` checks the body names the signed person, **ends the
     session first** (one approval, one suspension), then calls `suspend` naming the agent, its
     approver and the request. The agent asks with `langwatch ops suspend <userId> --reason`,
     and the operator's Agent access page lists their own requests waiting for the passkey.
   - Both doors use one browser passkey ceremony, moved from staff access into
     `@langwatch/browser-host/passkey`, and one cancelled-or-refused alert in
     `@langwatch/error-views/passkey-failure`.
7. **Unsuspend is a person's decision in Ops**, passkey-signed the same way. It claims the row
   (`suspending` or `active` to `lifted`, compare-and-set), so a suspension run still going stops
   at its next step. It releases the hold, reactivates the account unless it was retired before,
   re-enables exactly the recorded memberships (each one that the organization refuses, such as
   no free seat, is reported, not thrown), restarts the stopped runners and writes an audit row.
   Keys, virtual keys, sessions, CLI tokens and triggers stay off; the answer says so. No agent
   scope unsuspends.
8. **The record names everyone.** The row and the audit row carry the reason, the operator who
   ran or approved it, the agent and request when there was one, and the counts per step.
9. **`suspend` trusts its caller.** The passkey lives at the two doors; a peer that holds the
   token is trusted code, and its actor is typed (operator or agent; a detector joins later).

## Amendment, 2026-11-30: the four gaps left open

10. **Legacy project keys.** A step `legacy_keys`, straight after `api_keys`, retires the legacy
    key (the `apiKey` column on the project row) of every project in the person's own
    organizations: `ApiKeyApi.revokeLegacyProjectKeys` rotates each live one to a value no door
    resolves through `ProjectApi.revokeLegacyApiKeysForSuspension`, then forgets the answer the
    resolver held for the old key, so it is refused on the next request, not when the cache
    expires. The retired keys travel only between project and api-key. They stay retired on
    unsuspend (`legacy_project_keys` in `staysOff`), and no notice goes to the organization.
11. **Shared organizations: only what is the person's own.** A step `attributed_virtual_keys`
    revokes, in every organization the person belongs to, the virtual keys they created
    (`createdById`) or that are attributed to them (`principalUserId`), through
    `GatewayApi.revokeVirtualKeysOfUser` and the same `VK_REVOKED` path; another member's key
    stays. A product-managed key (Langy, CONNECT) answers to no person (ADR-210), so it stays too,
    even when the person's chat minted it (amended 2026-12-04). A trigger records no creator and a
    workflow runner serves a whole project, so neither
    is attributable to one person: in a shared organization both stay as they are, and the
    organization is still listed under `needsHuman`. Unsuspend gives back no virtual key.
12. **Several people per decision.** A decision names 1 to 25 different people and one reason.
    The Ops challenge hashes the sorted list, each person's newest suspension id and its status,
    whether a lift of it is under way (amended 2026-12-02), the reason, the operator and the moment, so a signature over a re-run cannot open a new
    suspension after a lift. An `account:suspend` request names `subjectUserIds`; the approval hash
    covers the sorted list and each person's basis, with whether a lift of it is still under way
    (amended 2026-12-02); the approver types every account's email (any order, one per line);
    the route refuses any body but exactly the signed list, ends the session, re-reads the bases
    and refuses the whole run with `account_suspension_decision_changed` unless they are the
    signed ones and no lift is under way, then runs the batch over them as `signedBases`; a
    change after that check is refused for that person alone by the guarded write.
    Each person gets their own row and their own outcome; a refusal (operator, self, unknown) is
    reported by user id and does not stop the others.
13. **A part-way failure is retried, then alerted.** A scheduled process manager on the worker
    (`accountSuspensionSweep`, every 5 minutes) reruns each `suspending` suspension whose last run
    ended over 2 minutes ago, with the actor it recorded: no new approval, since the steps are the
    ones already approved and each is idempotent. After 5 retries the row is `failed`, and the
    error `account suspension failed after retries` is logged once with the suspension, the person
    and the steps: the message the log alert filter matches, as in ADR-159. The Ops page shows a
    failed or stuck suspension with its failed steps and retries. An operator's own run resets the
    count; a failed suspension can still be lifted.
14. **Unsuspend can be finished.** The lift claim moves the row to `lifting`, which stops a run
    still going; when every restore step worked the row is `lifted`, otherwise it stays `lifting`
    and the next unsuspend finishes it. Only runners the suspension itself stopped are recorded
    and restarted, so a runner someone had stopped before stays stopped. A reservation set by hand
    above 0 comes back unreserved: no product path sets one. A stop someone makes between the
    run's scan and its stop, one call apart, is restarted by a lift: a stated limit.
15. **A lift always wins a race with a run.** A run that finds its row lifted gives back what it
    wrote after the lift restored it (hold, deactivation, membership, runners), unless a newer
    suspension exists (decision 18). A reactivation writes only when no
    hold is set in the same statement, so a hold set meanwhile is never cleared by it. Live keys
    and keys written revoked and still waiting for activation (up to a day) are revoked in one
    statement with the cause `suspended`, so an activation is refused; a key waiting longer is
    refused activation anyway.
16. **An unknown standing does not stop the account steps.** When an owner cannot say which
    organizations the person is in, the hold, the account and the person's own keys still go;
    every organization step is named failed, and the next run finishes it. The person's own
    membership is read by itself, never found in a page of members.
17. **An organization keeps its last administrator.** Organization refuses to disable the last
    active administrator (`cannot_disable_last_admin`), which every sole-member organization's
    member is. That membership stays enabled and is not a failed step: the account is retired, so
    it signs nobody in. A lift re-enables only a membership it finds disabled.
18. **One suspension at a time, lift included.** Postgres keeps at most one row per person that is
    not `lifted`, so a new suspension is refused (`account_suspension_lift_unfinished`) while an
    earlier lift is still restoring, and that lift never clears a newer suspension's hold. A lift
    claims only the suspension the operator signed; a newer one is refused as not suspended. A
    run that finds its row lifted reopens the lift (refused when a newer suspension exists) and
    runs the lift's restore again, so what it wrote after the lift goes back. A membership the
    lift could not give back keeps it `lifting`, unless the organization refused it (no free
    seat): that one is named for an organization administrator and the lift finishes.
19. **Fences that do not depend on timing.** The hold carries the id of the suspension that set it
    (`User.suspensionHeldBy`): setting takes it over, a release clears only its own, so a lift
    that is late can never give sign-in back under a newer suspension; a run whose hold landed
    after a newer suspension began hands the hold to that one, only while this run still holds
    it, and releases it again for that one when that one was lifted meanwhile, reactivating the
    account so a deactivation it wrote late does not outlast that lift, and records on a newer
    one that the account was not retired when it began, so its own lift reactivates it too (an
    account retired by hand in that window is reactivated: a stated limit); when no newer one is
    left, the run tries the reopen again, and releases its own hold if that still fails. A signed first
    suspension is
    written only while the person's newest suspension is still the one signed over, in the same
    insert, and one person's suspensions are written one at a time (a per-person lock), so the
    check sees every row written before it; a new row is stamped after the person's newest, so
    their suspensions sort in the order they were written whatever a server's clock says. Each lift attempt stamps
    its id on the row; an attempt overtaken by a newer one stops at its next step and cannot mark
    the row `lifted`; reopening a lift clears the attempt, so only the lift that takes it over can
    finish it. A lift and the passkey basis read the person's unlifted row before the
    newest, so equal timestamps cannot hide it. An Ops suspension runs only over the basis it was
    signed for (`account_suspension_decision_changed` otherwise). A suspension stamps keys that
    waited for activation up to twice the activation window, and both windows are read on the
    database's clock. A busy or retryable answer when a membership is given back keeps the lift
    open; only a lasting refusal (no free seat) is named and lets it finish. Stated limits: an
    attempt stalled across a whole newer lift and suspension may restore one membership or runner
    (never sign-in, which the hold refuses), and a run that crashes between disabling a
    membership and reopening the lift leaves that membership for an organization administrator,
    and an activation is one statement that re-reads the key's revocation cause after any lock
    wait, so its cutoff is stale only if that one statement is still running a day after it began. A run
    stalled across a newer suspension's whole lift (or across a lift and a third suspension) may
    leave the account deactivated with no hold; that fails closed, sign-in stays refused, and an
    operator reactivates the account by hand.

## Constants

| Name                 | Value                                     | Purpose                                  |
| -------------------- | ----------------------------------------- | ---------------------------------------- |
| Staff scope          | `account:suspend`                         | An agent's ask to suspend 1 to 25 people |
| People per decision  | 1 to 25, different                        | One reason, one passkey, one batch       |
| Sweep                | every 5 minutes, after 2 minutes, 5 tries | Finishes a part-way run, then alerts     |
| Alert message        | `account suspension failed after retries` | What the log alert filter matches        |
| Door permission      | `opsSuspend:create`                       | The agent route's declared door ask      |
| Key revocation cause | `suspended`                               | Why a key died; the CLI does not remint  |
| Audit actions        | `accountSuspension.suspended`, `.lifted`  | Rows in the platform audit log           |
| Reason length        | 1 to 500 characters                       | Same as a staff access reason            |

## Invariants

| Invariant                      | Meaning                                                              | Test anchor                              |
| ------------------------------ | -------------------------------------------------------------------- | ---------------------------------------- |
| No unapproved agent run        | An agent reaches `suspend` only through a redeemed, approved session | door + route integration tests           |
| One approval, one suspension   | A second call on the same session is refused as ended                | staff-access integration test            |
| Signed subject                 | The route refuses a person other than the one the passkey signed     | `staff_suspend_subject_mismatch` test    |
| Shared organizations untouched | No key, virtual key, trigger or runner changes in a shared org       | service unit test over peer doubles      |
| Same end state twice           | A rerun changes nothing and reports zero new changes                 | service unit + Postgres integration test |
| Undo gives back sign-in only   | Unsuspend re-enables account and recorded memberships, nothing else  | service unit test                        |
| A signature applies once       | The challenge binds the newest suspension id and a 5 minute moment   | rules unit test                          |
| Nothing else reactivates       | User refuses `reactivate` while the hold is set                      | user service unit test                   |
| Operators are never suspended  | Refused before any write                                             | service unit test                        |

## Gates

| Path                                        | Reversible?               | Blast radius             | Required gate                                     |
| ------------------------------------------- | ------------------------- | ------------------------ | ------------------------------------------------- |
| `AccountSuspension` table, request column   | Yes (additive migration)  | Small                    | Migration lint; Postgres integration test         |
| Owner bulk operations (keys, VKs, triggers) | Yes (code)                | Large (credentials)      | Owner unit + integration tests, scoped by org ids |
| `account:suspend` scope + door permission   | Yes (code)                | Large (agent write path) | Door, route and approval integration tests        |
| Running a suspension                        | Partly: keys stay revoked | One account              | Preview first, passkey, audit row before `active` |
| Ops page                                    | Yes                       | Small                    | Component tests, screenshots on a stack           |

## Rejected alternatives

- **In the ops module:** ops already holds many unrelated operations, and the automatic check
  would depend on all of the back office to reach one operation.
- **In staff-access:** a person in Ops and the automatic check do not go through agent access.
- **`AuthzApi.offboard` per organization:** it removes grants and memberships for good; a
  suspension must come back.
- **A pending table and approval queue of our own for agents:** ADR-202 already has the request,
  the passkey over its hash, PKCE, address pinning, expiry and the trail. A second one would be
  a second place to get it wrong.
- **Unsuspend gives keys back:** a key an abuser held is burnt; the owner mints new ones.

## Consequences

- An organization with another member keeps running; a person reads `needsHuman` and decides.
- Disabling a membership frees its seat and starts its seat hold; re-enabling needs a seat, and
  an organization at its seat limit answers that membership as not restored.
- A shared organization whose only administrator is suspended has no administrator who can sign
  in; the account retirement already did that, and the preview shows it under `needsHuman`.
- A directory sync can add the person back to an organization, but cannot sign them in: the
  account stays retired and held.
- A runner created after the suspension carries the stop of the project's other runner, as long
  as the deployment still names the project's organization; a stop it cannot read fails the run.
  A runner whose organization left the map, or that was deleted with it or by the weekly
  clean-up, leaves no stop to carry; the account is retired and its keys are revoked, so nothing
  it controls can start a run.
- Approval needs one person, as in ADR-202; a second approver is that ADR's follow-up.

## References

- Specs: `modules/account-suspension/specs/`, `modules/staff-access/specs/staff-access-suspend.feature`
- ADR-202 (agent access), staff-access module ADR-002 (the copy, the first approved write)

## Challenge, 2026-11-28

| Finding                                               | Taken? | Where                                                     |
| ----------------------------------------------------- | ------ | --------------------------------------------------------- |
| Another path (Ops users page) reactivates the account | Yes    | Decision 2, step 2: the user hold                         |
| A directory sync reactivates the account              | No     | It re-adds a membership only; the account stays retired   |
| An old Ops signature replays after a lift             | Yes    | Decision 6: newest suspension id and a 5 minute moment    |
| One failed step stops the rest                        | Yes    | Decision 2: every step runs, spending stops first         |
| A second own account makes the organization shared    | Partly | Decision 3: suspend both; no operator-picked list         |
| Unsuspend restores more or less than was taken        | Yes    | Decision 4: prior state recorded before each change       |
| Suspend and unsuspend race                            | Yes    | Decision 7: compare-and-set claim, run stops at next step |
| Re-enabling at the seat limit throws                  | Yes    | Decision 7: reported per membership                       |
| An agent approval is rubber-stamped                   | Yes    | Decision 6: preview on the page, email typed              |
| Store a runner's prior reserved concurrency           | No     | Runners carry none today; resume clears the reserve       |

## Amendment 2026-12-02: an agent approval signs each person's suspension

An agent approval signed while a person's suspension was open still ran after an operator lifted
it, and opened a new suspension. The approval hash now covers each person's basis and whether a
lift is under way (`AccountSuspensionApi.findSuspensionBases`), and the run checks them against
the stored signed hash, as the Ops decision checks its signature. An approval signed while a lift
was under way never runs: once the lift finishes the basis reads the same, so it is refused
outright. The Ops challenge signs the unfinished lift too, so an Ops signature made during a lift
no longer verifies once it finishes. Trade-offs: a person changed before the check refuses the whole run, as one changed basis
fails an Ops signature, while a change after it refuses that person only; an approval signed before this
change no longer matches and is refused, so its agent asks again; no column stores the bases, the
signed hash pins them.

## Amendment 2026-12-03: what descends from the person goes too

Credentials now record the person they descend from (ADR-210), so a service key the person made in
a shared organisation, and every key and virtual key made through it, answers to them. Standing
alone would only pause those while the account is retired, and a lift would give them back, which
decision 7 rules out. So the `api_keys` step also revokes every key whose lineage person is the
suspended person, in every organisation, and the `attributed_virtual_keys` step also revokes the
virtual keys whose lineage person they are, in every organisation they belong to. Keys of the
organisation that descend from another member stay as they are. No index serves the key's
lineage column, so each run of the `api_keys` step reads the whole key table once; a suspension
is rare and operator-run, so that cost is accepted until it shows.

## Amendment 2026-12-23: scheduled work stops with the organisation's standing

A suspension ended credentials and triggers but touched no schedule, and no schedule asked whether
anybody was left: a project whose only member was suspended kept its daily topic clustering. Now
**every schedule that works for a project or an organisation asks its standing as it fires**
(ADR-210) and does nothing when nobody in the organisation stands. Work that knows only its
project asks `ProjectApi.mayRunScheduledWork`; work that holds its organisation asks
`AuthzApi.getStanding`, once per organisation in a pass, so nothing is looked up twice. A shared
organisation still has somebody standing, so its schedules run, as in decision 3.

- **Asked in the intent, never in the process manager**, whose evolve stays pure. The wake still
  fires and the schedule stays armed, so a lift resumes it at its next slot with nothing to
  restore and no fence to add. A skipped pull records `run_skipped`, which frees the run for that
  slot and shows in no history. After a lift, work catches up only as it would after an outage: a
  pull reads on from its cursor, a batch evaluation judges at most 7 windows, the rest start afresh.
  An organisation the registry never reconciled is found by its next daily walk, as any new one is.
- **An unreadable standing never runs the work.** Topic clustering, pulls and the GitHub sweep are
  retried by the outbox, 3 attempts in all; a pull and a clustering run then record a failed run,
  so the slot is free, and the sweep waits for its next wake. A batch evaluation is retried by its command
  queue. A micro-batch keeps its queue, and spend spike rules and the registry pass over that
  organisation, each until the next tick.
- **Asked by:** topic clustering, ingestion pulls, batch and micro-batch online evaluations, spend
  spike rules, the agent registry's traffic pass and daily walk, the GitHub branch sweep.
- **Already stopped:** Lens insights (their own run gate), weekly digests (retired people are
  skipped), trigger reports, graph alerts and settlements (step 7; they stay off after a lift).
- **Left running on purpose:** billing, metering, usage limits, retention, prunes, reconciles of
  records and deadlines of runs already in flight. These close the books or finish work, and a
  suspended organisation must not escape them. Automatic credit top-up is among them, and so is
  the gateway's unbudgeted spend sweep, a fleet-wide read of the spend ledger.
- **New schedules** that do a project's or an organisation's own work ask the same question.

Rejected: a check in the eventing runtime (it would stop billing, retention and this module's own
sweep too, cannot see inside a fleet-wide pass, and a framework package asks no feature); a step
that disarms each schedule (a second record of standing, with a restore and a race per schedule);
a suspended flag on the organisation (ADR-210 rejected it).

## Amendment: a time-boxed lease (ADR-219)

The one-approval-one-suspension rule of decision 6 holds for `account:suspend`. A second scope,
`ops:lease`, lets one approval suspend many accounts over 1 to 8 hours, through the same route,
door permission and `suspend`, only for accounts its guards allow and within hourly caps; it never
unsuspends. ADR-219 decides it.
