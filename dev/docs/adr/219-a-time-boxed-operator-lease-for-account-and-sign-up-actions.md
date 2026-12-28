# ADR-219: A time-boxed operator lease for account and sign-up actions

**Status:** Accepted

> One line: one passkey approval of the staff access scope **`ops:lease`** gives an operator's
> agent a **lease** of 1 to 8 hours in which it may suspend new, unpaid, sole-member accounts
> (ADR-209) and ban sign-up email domains no established account uses (ADR-218), as often as the
> per-hour caps allow, without a second approval. It never unsuspends or unbans.

## Context

- ADR-209 and ADR-218 give an agent one write per approval: the passkey signs the exact people
  or domains, and the route ends the session before the write runs.
- Some operator work is a run of small, same-shaped actions over a few hours: suspending new
  accounts that break the terms, refusing sign-ups from a domain, again and again. One approval
  per action means a passkey prompt every few minutes, and the work drifts back to standing
  infrastructure access, which ADR-202 set out to remove.
- The accounts such work reaches share a shape a guard can check without a person reading
  them: a day or two old, in no organization anyone else is in, nothing ever paid. A domain they
  use has no account older than that.

## Decision

1. **A new platform scope, `ops:lease`, approved alone.** The request names no organization,
   person or domain; it may name the ops functions the scope reaches (decision 9). It carries
   `leaseMinutes`, 60 to 480, default 60. The passkey signs the lease length with the request,
   so the length the approval page shows is the one that runs. Other scopes' hashes are
   unchanged.
2. **The lease starts at redeem.** The ops token lives `leaseMinutes` from redeem, pinned to the
   request's address like every staff session; the request still waits at most 2 hours to be
   redeemed. Nothing extends a lease: more time is a new approval.
3. **Same routes, same door permissions.** `POST /api/staff-access/ops/suspensions` and
   `POST /api/staff-access/ops/banned-email-domains` serve a lease too. The `staff_access` door
   answers `opsSuspend:create` and `opsBanDomain:create` for an `ops:lease` session as well as
   for the one-write scopes, and nothing else new. A lease's write does not end its session.
   The one-write scopes keep ADR-209 and ADR-218 exactly: signed names, session ended first.
4. **Guards per target, checked before any write; a refused target does not stop the others.**
   A call names 1 to 10 targets, run one after another, each guarded right before its own
   write. Any read a guard needs that fails refuses the target. An account is refused when:

   | Code                                   | When                                                                                                                                                |
   | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `staff_lease_account_not_recent`       | unknown, or created more than 48 hours before the call                                                                                              |
   | `staff_lease_account_suspended_before` | it was suspended before, open or lifted: a person's lift is never undone by a lease                                                                 |
   | `staff_lease_account_shared`           | an organization it belongs to has any other member, enabled, disabled or retired, or a pending invite; or an invite to its address is open anywhere |
   | `staff_lease_account_paying`           | one of its organizations has a subscription in any state or a plan that is not free, or billing or the plan cannot answer                           |
   | `staff_lease_account_domain_in_use`    | its email domain, unless a consumer mail provider, is one a lease could not ban (below), counting every other account on it                         |

   A domain is refused with the ban's own codes (malformed, bare or public suffix, consumer mail
   provider; ADR-218 v3 and v4); with `staff_lease_domain_established` when an account on it or on
   a subdomain, in its ASCII or Unicode form, was created more than 48 hours before the call, or
   more than 25 accounts use it; and with `staff_lease_domain_in_use` when any account on it would
   be refused as shared or paying, or a person lifted its suspension. An account suspended now
   does not count against its domain, so a lease can suspend a domain's new accounts one by one
   and then ban it. The guard reads the widest parent a ban could still name: `eu.acme.example`
   is judged with every account on `acme.example`. Operators and the approver stay refused by the
   suspension itself (ADR-209, decision 5).

5. **Caps per lease, per rolling hour: 30 accounts and 12 domains.** Each call counts the
   targets it names against those the lease's calls named in the hour before it, and writes its
   trail row with that count, in one short transaction that locks the request row, so two calls
   at once cannot both take the last slot. The lock covers the count and the trail row only,
   never a write. A call over the cap is refused whole with `staff_lease_cap_reached` (429).
   Each target is guarded, then the lease is read again, then written: a revoke or the end of
   the lease stops the rest of the call, and each target not run is answered as refused with
   the session's own code. A suspension is signed with the basis the guard read, so a lift that
   lands after the read refuses that write (ADR-209, decision 12). A write that fails is that
   target's answer (`staff_lease_target_failed`, outcome unknown, when unhandled); the call
   answers every target.
6. **No undo through a lease.** No route, scope or function unsuspends or unbans; both stay a
   person's passkey-signed decision in Ops.
7. **The record names the lease.** Each call writes its trail row before it runs, naming every
   target the call named (refused ones too) as its `functionInput`. A
   suspension's actor is the agent, with the operator who approved the lease and the lease's
   request id, so its audit row is ADR-209's; a ban row records `via: agent` and the lease's
   request id (ADR-218). The reason is the lease's reason.
8. **The operator ends it at once.** Revoking the session on `/ops/agents`, revoking the agent
   or the kill switch ends the lease before its next call, as for every staff session (ADR-202).
   The approval and redeem mails to the other operators name the lease length. A suspension a
   lease began and a step of which failed is finished by the suspension sweep after a revoke, as
   a one-write approval's is (ADR-209, decision 13): the revoke stops new decisions, and a
   person's lift stops a running one (ADR-209, decision 15).
9. **Reads to find targets.** A new ops function `signups.recent` lists accounts created in the
   last 1 to 48 hours, newest first, each with its email, creation time, organizations (name and
   other enabled members) and the guard's answer (null when a lease may suspend it). `ops:lease`
   reaches `signups.recent`, `signup.banned_domains` and `users.find`, and no other function.
   It is the one registry function declared `signupIdentity`, the only output allowed an email
   and an organization name; each account's organizations are a page of the first 10.
10. **CLI.** `langwatch ops access request --scope ops:lease --duration 4h --reason <text>`
    asks for the lease and, with `--wait`, keeps its token in the ops session file.
    `langwatch ops suspend <ids>` and `langwatch ops ban-domain <domains>` use a live lease from
    that file without a new prompt, and fall back to the one-write approval otherwise.

## Constants

| Name             | Value                                                 | Why                                   |
| ---------------- | ----------------------------------------------------- | ------------------------------------- |
| Scope            | `ops:lease`                                           | the lease                             |
| Lease length     | 60 to 480 minutes, default 60                         | decision 11                           |
| Account age      | at most 48 hours at the call                          | covers a lease approved late in a day |
| Targets per call | 1 to 10                                               | a short call, a short lock            |
| Caps             | 30 accounts and 12 domains per lease per rolling hour | decision 11                           |
| Door permissions | `opsSuspend:create`, `opsBanDomain:create` (existing) | no new permission                     |
| Ops function     | `signups.recent`                                      | find targets                          |

## Rationale

11. **Why 8 hours and these caps.** 8 hours is one working shift: a lease lasts at most 8
    hours from its pickup, and the next shift approves its own. The caps sit well
    above the pace this is for (one account every few minutes, one domain every few) and bound
    the worst a leaked or misused lease can do over its whole life: 240 new, unpaid, sole-member
    accounts and 96 unused domains. Ops gives back sign-in and unbans; the keys a suspension
    revoked stay revoked (ADR-209, decision 7), which is why the account guards are strict.
12. **Why guards, not names.** A one-write approval is safe because a person reads the names. A
    lease has no names to read, so the guard carries that weight: everything a real customer
    builds (a second member or an invitation, a subscription or a paid plan, an account older
    than two days) puts them, and their email domain, out of its reach.

## Invariants

| Invariant                                   | Test anchor                                      |
| ------------------------------------------- | ------------------------------------------------ |
| One approval, many writes, only on a lease  | lease integration test: two suspends, two bans   |
| One-write scopes still end their session    | ADR-209 and ADR-218 integration tests, unchanged |
| An account guarded when read is not written | lease rules test per code; live api lease suite  |
| A guarded domain is never banned            | lease rules test; lease integration test         |
| The cap holds under two calls at once       | Postgres integration test of the locked count    |
| A revoked lease writes nothing              | lease integration test                           |
| No lease reaches an undo                    | door test: no other permission answered          |

## Gates

| Path                     | Reversible?              | Blast radius                         | Gate                                   |
| ------------------------ | ------------------------ | ------------------------------------ | -------------------------------------- |
| `leaseMinutes` column    | yes (additive, nullable) | small                                | migration lint                         |
| Door answering the lease | yes (code)               | large: an agent's repeated writes    | door and route integration tests       |
| Guards and caps          | yes (code)               | the accounts a lease may reach       | unit tests per code; Postgres cap test |
| `signups.recent`         | yes (code)               | new accounts' emails to an ops token | scope fit test; 48 hour window         |

## Rejected alternatives

- **A longer one-write session:** the same prompt per write, only later.
- **New routes and permissions for the lease:** two routes doing one write under two names; the
  door already maps a permission to the scopes that answer it.
- **Pre-signing a pattern (a domain suffix, an email shape):** a pattern wide enough to keep up
  is wide enough to reach a customer.
- **Letting a lease undo its own writes:** an undo reopens what was closed on an injected prompt
  (ADR-218, decision 6); a person fixes mistakes in Ops.
- **Guards with no cap:** guards bound who; only a cap bounds how many.

## Consequences

- A suspension or ban under a lease reads like one under a one-write approval in Ops and the
  audit log, with the lease's request id.
- A new account that is a real trial, alone, unpaid and with nobody invited, can be suspended in
  its first two days. Ops lifts it, which gives back sign-in but not its keys, and the audit row
  names the lease that did it; a lease never suspends it again.
- `signups.recent` gives an ops token the emails of the last two days' accounts; only a lease or
  `ops:read` reaches it, both passkey-approved, and every call is trailed. It reads the newest 500
  of them and reads each domain once per call; a last page cut at 500 still says `truncated`.
- The guard reads membership, then the suspension writes; nothing holds the organization between
  the two. A member who joins in that moment does not stop the write. The suspension still leaves
  the organization itself alone (ADR-209): it disables only the target's own membership and keys
  there, and Ops lifts it. Closing it fully needs the suspension to refuse a shared account
  inside its own run, under the lock membership admission takes.
- A capped call answers `retryAfterMs` as one hour, the longest wait, not the exact one.
- A ban the organization module refuses for one domain is answered as refused for that domain;
  the call goes on with the rest.

## References

- ADR-202 (agent access), ADR-209 (suspension), ADR-218 (banned domains)
- Spec: `modules/staff-access/specs/staff-access-lease.feature`

## Challenge

| Finding                                                                  | Taken? | Where                                                        |
| ------------------------------------------------------------------------ | ------ | ------------------------------------------------------------ |
| A domain whose accounts are all new can belong to a paying team          | Yes    | Decision 4: `staff_lease_domain_in_use`                      |
| A sole member with a pending invite is a real team in the making         | Yes    | Decision 4: a pending invite counts as another member        |
| The domain read missed subdomains and Unicode names                      | Yes    | Decision 4: subdomains, ASCII and Unicode forms              |
| A lift is not undone in Ops: keys stay revoked                           | Yes    | Rationale 11 and Consequences say so                         |
| A lease can suspend again an account a person just lifted                | Yes    | Decision 4: `staff_lease_account_suspended_before`           |
| A revoke mid-call does not stop the rest of the call                     | Yes    | Decision 5: the lease is read again before each target       |
| A lock held across a batch blocks a revoke                               | Yes    | Decision 5: the lock covers the count and trail row only     |
| The sweep finishes a lease suspension after a revoke, guards unread      | No     | Decision 8: same as a one-write approval; a lift stops it    |
| A token used from behind the same shared address gets the whole lease    | No     | ADR-202's address pin and the caps bound it; stated here     |
| A new account on an established team's domain passes the account guards  | Yes    | Decision 4: `staff_lease_account_domain_in_use`              |
| An invite addressed to the target from another organization is not read  | Yes    | Decision 4: an open invite to its address counts as shared   |
| Ten targets guarded at once leave a window before the last write         | Yes    | Decision 4: each target guarded right before its write       |
| A failed member or invite read could let a shared account through        | Yes    | Decision 4: any failed read refuses                          |
| The guard counts enabled members, the suspension counts every membership | Yes    | Decision 4: any other member, disabled or retired, is shared |
| Every account a lease suspended blocked its domain from the next action  | Yes    | Decision 4: an account suspended now does not count          |
| A subdomain's account passed beside an established parent domain         | Yes    | Decision 4: the guard reads the widest bannable parent       |
| `signups.recent` read each busy domain once per account                  | Yes    | Consequences: each domain once per call                      |
| The lease write did not sign the basis the guard read                    | Yes    | Decision 5: the suspension is signed with it                 |
| A failed write lost the answers of targets already written               | Yes    | Decision 5: a failed write is that target's answer           |
| The lease was read before the guard, not before the write                | Yes    | Decision 5: guarded, read again, then written                |
| A member who joins between the guard and the write is not seen           | No     | Consequences: stated, with what closing it takes             |
