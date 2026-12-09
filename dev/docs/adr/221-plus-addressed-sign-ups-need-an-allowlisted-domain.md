# ADR-221: One account per inbox, with an exemption list operators manage at runtime

**Date:** 2026-12-04 (revised 2026-12-05)

**Status:** Accepted

> One line: a new account is refused when an existing account already holds the same **inbox**
> (the address without its `+tag`, and on Gmail without dots); otherwise it is admitted. Every
> account-creation door asks **one rule** in organization. On a domain on the
> **`PlusAddressDomain`** list, plus addresses may share an inbox; operators change the list from
> Ops with a **passkey** or through an agent whose passkey-approved request names the domains
> (ADR-202, ADR-218). Cloud always; a self-hosted installation opts in with a licence.

## Context

- `SignUpPolicyService.checkSignUp` (organization) is the account-creation policy. Better Auth's
  user-create hook (email, social, generic OAuth, SSO first sign-in), the sign-up form, the
  verification link, enrolment and the passkey door ask it before writing a `User` row.
- SCIM provisioning writes users through `UserApi.create` and asks no policy. Invitations ask no
  policy, and a pending invitation admits its address at sign-up whatever the domain. The
  Better Auth hook skips any refusal when an SSO connection governs the address.
- The CLI device login approves a session for a person already signed in; it creates no account.
- In open mode with no `SIGN_UP_ALLOWED_DOMAINS`, `checkSignUp` answers allowed right after the
  banned-domain read, before the `ADMIN_EMAILS` and invitation branches.
- ADR-218 is the shape for an operator-managed sign-up domain list: one organization table, Ops
  page, a one-write staff-access scope whose passkey hash covers the names, an ops read function.
  Its Ops ban and unban are plain `ops:manage` mutations; only suspend (ADR-209) is
  passkey-signed in Ops.
- auth depends on organization, so organization cannot take `AuthApi` as a peer. A channel tier
  may bind another module's `*Api` without a peer-cycles edge (ARCHITECTURE.md, "A channel may be
  bound to another module's `*Api` token").

## Decision

1. **One rule, in organization.** `PlusAddressPolicyService.check` answers one address. The inbox
   (`inboxOf`, organization-contract) is the trimmed address lowercased with its name cut at the
   first `+`; on `gmail.com` and `googlemail.com` the dots in the name are dropped too and the
   domain is `gmail.com`. Elsewhere a dot is part of the name. The rule asks the user module for
   the accounts holding that inbox (`UserApi.findInboxHolders`, user owns `User`): none admits;
   one or more refuses with reason `inbox_taken`, unless the domain is exempt. A plus address on
   a free inbox is admitted. A failed read throws (fail closed). Rejects: refusing every plus
   address off a list (v1 to v9), which refused people who use tags on their own inbox.
2. **Where it applies.** Always on Cloud, reading no licence. A self-hosted installation has it
   off by default, licensed or not; `SIGN_UP_RESTRICT_EMAIL_ALIASES=true` (organization's config,
   default false) turns it on where licensing's platform gate answers yes
   (`LicensingApi.getPlatformSsoLicence`, which throws when the licence store does not answer).
   Without a licence the setting does nothing. The Ops section says whether it applies.
3. **First in `checkSignUp`.** The rule runs before every other branch, including the open-mode
   early answer; when it refuses, the installation's own settings answer first, so a taken and a
   free inbox read alike when the settings refuse both. An exact `ADMIN_EMAILS` address passes. A
   pending invitation and a governing SSO connection do not admit a taken inbox: the hook never
   skips an `inbox_taken` refusal.
4. **Every door; invitations and SCIM never ask.** The `checkSignUp` callers (Better Auth's
   user-create hook for social, OAuth and SSO first sign-in, the sign-up form, the sign-up link,
   enrolment and the passkey door) refuse after the address is proven. Invitations and SCIM read
   no account, so neither tells whether an inbox has one: an invitation is sent, and accepting it
   creates the account through the doors, which refuse; a directory push mints the account its
   identity provider names, and by default (owner, v11) is exempt from decision 11 too: user's
   created fact names SCIM's system actor, and organization skips it. Existing accounts are never
   re-checked.
5. **Nothing tells before proof (ADR-117).** The sign-up link request on a taken inbox answers as
   for a new address, writes no token, and mails the holding account's stored address the
   existing "You already have a LangWatch account" email. The verdict carries that address
   (`holderEmail`, oldest account first) for this door alone; it never goes into an error, its
   message or its meta. Every spelling of an inbox spends that inbox's hourly link budget.
6. **One refusal.** Reason `inbox_taken`, handled error `auth_sign_up_inbox_taken` (403),
   "This inbox already has an account", a stable sign-in error code for the `?error=` screens.
7. **The exemption list.** `PlusAddressDomain`, owned by organization, platform-wide like
   `BannedEmailDomain`: domain (unique), optional reason, who listed it (null for the seed),
   `via` (`ops`, `agent`, `seed`), the staff access request an agent's write ran under, when. On a
   listed domain or a subdomain, plus addresses may share an inbox; the list is read only when an
   inbox is taken. `SIGN_UP_ALLOWED_DOMAINS` entries (in their ASCII form) are exempt too. The
   migration that creates it inserts `langwatch.ai` (`via: seed`) with `ON CONFLICT DO NOTHING`.
   A consumer mail provider or a public suffix cannot be listed.
8. **Ops: list, allow, remove, each passkey-signed once.** A section on the Banned email domains
   page. organization's tRPC `plusAddressDomains.find` (`ops:view`) answers the list and whether
   the rule applies. The ops module serves the ceremony, `opsPlusAddressDomains.options` and
   `.decide` (`ops:manage`): `options` hashes the change, the domains as stored, the reason, an
   issued moment and a random nonce; the operator signs; `decide` verifies within five minutes and
   calls `OrganizationApi.changePlusAddressDomains` with the nonce, which organization claims
   once (Redis, set-if-absent, ten minutes) before it writes. Rejects: the ceremony in
   organization (a contract package cycle with auth) and an unsigned mutation.
9. **Agent Access: one scope, one write per approval.** `signup:allow-plus-domain`, approved
   alone, names 1 to 25 domains and the change (`allow` or `remove`); the passkey hash covers
   both. `POST`/`DELETE /api/staff-access/ops/plus-address-domains` refuse a body or method other
   than what was signed, end the session before they run, and write the stored domains. Door
   permission `opsPlusDomain:manage`. The lease (ADR-219) does not reach it.
10. **Staff read.** Ops function `signup.plus_address_domains` lists the exemption list with who,
    when and how, answering user ids, never emails.
11. **After the fact, event-driven.** A door's check and the write after it are two steps, so two
    accounts can still land on one inbox. Organization's
    `organization_inbox_claim` pipeline settles each new account's inbox from user's
    `lw.user.created` (a peer subscriber; `backfilled` facts mint no job and are skipped), after the
    account's row committed. `PlusAddressPolicyService.findRefusedClaims` applies decision 1's gates
    (not enforced and exempt domain refuse nothing; a new account at an exact `ADMIN_EMAILS` address
    is never refused, but newer accounts after it are; no inbox refuses nothing), reads the account
    (`UserApi.findById`) and the inbox's holders oldest first (`findInboxHolders`, by creation then
    id), and refuses the new account and every holder after it when an older one exists. Holders
    older than the new account and an exact `ADMIN_EMAILS` address are never refused. Of two
    accounts created at once, whichever fact is handled second sees both rows and refuses the newer,
    so the clash resolves by commit order, with no lock. Each refusal is organization's own fact,
    `lw.organization.inbox_claim_refused { tenantId, userId, holderUserId, domain, occurredAt }`
    (ids and a domain, never an address), on aggregate `organization_inbox_claim` keyed by the
    refused account, idempotency key its id. A process manager keyed by the refused account
    (`inboxClaimDeactivation`) arms one `deactivate` intent on the account's first refusal and none
    on a repeat; the outbox delivers it later, so no send nests inside user's recording of the
    created fact. The intent calls `UserApi.deactivate` (skipped when already deactivated) then
    always `recordDeactivated`, which user keys on the stored stamp, so a retry after a failed fact
    records it once; actor `system:organization-service`; a gone account is left as it is. A
    refusal from user (the last active platform operator) is retired by the outbox at once and
    logged ("exhausted delivery attempts"); other failures stop after 5 attempts. A live session
    ends within 30 seconds (auth's browser session refuses a deactivated person once its person
    cache expires). Organization calls user, not `AuthApi.deactivateUser`, which also revokes
    sessions and CLI tokens and writes authz standing at once: binding `AuthApi` would add an
    auth-contract dependency (lockfile and project references) and leave the worker test without
    the real write. The 30 seconds bound the session; the CLI lookup checks `deactivatedAt`; authz
    standing follows `lw.user.deactivated`. A directory push is exempt (decision 4):
    `UserApi.create` takes an optional `actor`, stamped on the created fact and stored as
    `User.createdBy` (`system:scim`); organization skips a SCIM created fact, and `findInboxHolders`
    answers each holder's `createdBy`, so no account SCIM created is ever refused, whichever fact is
    handled last. Operators reactivate a refused account in Ops; a reactivated account stays.
    Not settled: an account whose created fact failed to record (social and SSO sign-ups record it
    best effort), and an operator's email change to another spelling of a held inbox.

## Constants

| Name              | Value                                                      | Purpose                         |
| ----------------- | ---------------------------------------------------------- | ------------------------------- |
| Table             | `PlusAddressDomain`                                        | the exemption list              |
| Seeded domain     | `langwatch.ai`                                             | our own team keeps tag accounts |
| Opt-in            | `SIGN_UP_RESTRICT_EMAIL_ALIASES`, default `false`          | self-hosted, with a licence     |
| Refusal reason    | `inbox_taken`                                              | `SignUpRefusalReason`           |
| Sign-up error     | `auth_sign_up_inbox_taken`, 403                            | the sign-up refusal             |
| Permission        | `ops:view` / `ops:manage`, `at: "platform"`                | read / signed write             |
| Signed-write TTL  | 5 minutes                                                  | the Ops ceremony                |
| Nonce claim       | Redis set-if-absent, 10 minutes                            | one use per Ops signature       |
| Scope             | `signup:allow-plus-domain`                                 | the agent's approved write      |
| Domains per write | 1 to 25                                                    | one approval                    |
| Door permission   | `opsPlusDomain:manage`                                     | the agent routes                |
| Routes            | `POST`/`DELETE /api/staff-access/ops/plus-address-domains` | agent write                     |
| Ops function      | `signup.plus_address_domains`                              | the agent's read                |

## Invariants

| Invariant                                                     | Meaning     | Test anchor                                      |
| ------------------------------------------------------------- | ----------- | ------------------------------------------------ |
| A plus address on a taken inbox is refused; on a free one not | decision 1  | unit: sign-up policy; installation test          |
| `name` is refused when `name+a` holds the inbox               | decision 1  | unit: sign-up policy                             |
| Gmail dots, case and googlemail.com are one inbox             | decision 1  | unit: policy; repo integration for the lookup    |
| A dot stays part of the name off Gmail                        | decision 1  | unit: policy                                     |
| Cloud applies it; self-hosted only opted in with a licence    | decision 2  | unit: policy; installation test                  |
| A governing SSO connection does not admit a taken inbox       | decision 3  | unit: hook                                       |
| Invites and SCIM read no account                              | decision 4  | unit: invitations service, SCIM                  |
| The link request on a taken inbox says nothing new            | decision 5  | unit: sign-up verification service               |
| A listed domain lets plus addresses share an inbox            | decision 7  | unit: policy; installation test                  |
| A read failure refuses                                        | fail closed | unit: lookup and licence throw                   |
| An Ops write needs a fresh signature over exactly it, once    | decision 8  | unit: other domain, change, expired, replay      |
| An agent writes only what was signed, once                    | decision 9  | integration: mismatch refused, second call ended |
| The LIKE match takes `_` and `%` literally                    | lookup      | repo integration                                 |
| An existing account is untouched                              | no re-check | unit: enrolment                                  |
| Two accounts created at once on one inbox leave the older one | decision 11 | unit: policy, pipeline (both orders); worker     |
| A replayed created fact changes nothing                       | decision 11 | unit: pipeline run twice; process repeat         |
| A deactivation user refuses is retired, not retried forever   | decision 11 | worker: last active operator                     |
| A refusal names ids and a domain, never an address            | decision 11 | unit: pipeline                                   |

## Assumptions

| Assumption                                                              | What breaks if false                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Every account creation goes through `checkSignUp`, SCIM aside           | a new door would bypass the rule; the spec lists paths                    |
| Real people rarely hold two accounts on one inbox                       | such a person signs in with their first address, or a domain is listed    |
| The platform licence gate answers yes on Cloud and with a valid licence | the rule would be off where it should be on, or on where nobody bought it |
| Every account creation commits before its created fact is handled       | two accounts could each be handled before the other committed             |

## Gates

| Path                                  | Reversible?                   | Blast radius         | Gate                                                     |
| ------------------------------------- | ----------------------------- | -------------------- | -------------------------------------------------------- |
| Migration creating the table and seed | no (rollback keeps the table) | small, additive      | IF NOT EXISTS, ON CONFLICT, IRREVERSIBLE header, review  |
| StaffAccessRequest columns            | no                            | small, defaulted     | IF NOT EXISTS, constant defaults                         |
| `User.createdBy` column               | no (rollback keeps it)        | small, nullable      | IF NOT EXISTS, one ALTER, no default                     |
| Sign-up refusal                       | yes (list the domain)         | large: every sign-up | unit per path, default-settings test, fail closed tested |
| Ops signed write                      | yes                           | medium               | declared permission, signature tests                     |
| Agent write                           | yes (operator reverses)       | medium               | passkey over exact names and change, one-write session   |
| Deactivation after the fact           | yes (operator reactivates)    | medium: new accounts | both orders, both queues, run twice, bounded attempts    |

## Schema

```prisma
model PlusAddressDomain {
  id                   String   @id
  domain               String   @unique // lowercase ASCII, no leading dot, two labels or more
  reason               String?
  allowedById          String?  // the operator, or who approved the agent; null for the seed
  via                  String   @default("ops") // "ops", "agent" or "seed"
  staffAccessRequestId String?
  createdAt            DateTime @default(now())
  @@index([createdAt])
}
// User (v11)
  createdBy          String?  // who minted it: "system:scim" for a directory push, else NULL
// StaffAccessRequest
  plusAddressDomains String[] @default([])
  plusAddressChange  String?  // "allow" or "remove", only with signup:allow-plus-domain
```

## Rejected alternatives

- A `kind` column on `BannedEmailDomain`: its unique domain and unban-by-name would change.
- Reusing `StaffAccessRequest.bannedDomains`: the approval page labels it as domains to ban.
- Two scopes (allow, remove): one scope plus a signed change is the same size and the ask names one.
- The Ops ceremony in organization through a channel bound to `AuthApi`: the peer cycle is avoided,
  but the contract package cycle is not (v4).
- A seed in a separate data step: the new api serves before the worker's upgrade runs it.
- A feature flag: Cloud is always on; a self-hosted installation opts in with one setting.
- Refusing every plus address off the list (v1 to v9): it refused people tagging their own inbox.

## Consequences

- Positive: one inbox maps to one account unless its domain is listed; plus addresses on a free
  inbox keep working; our team keeps tag accounts on `langwatch.ai`.
- Negative: every sign-up reads `User` once, through one of two expression indexes
  (`20261205160000_user_inbox_lookup_indexes`): the lowercased address with `text_pattern_ops`
  for the equality and the `name+` range, and the Gmail form on Gmail domains. Each build takes a
  SHARE lock on `User` unless an operator pre-builds it concurrently, as the migration says.
- Neutral: an operator can still change an existing account's email to any address in Ops.

## Open questions

- Whether the lease (ADR-219) should ever remove a domain from the list (owner: operators).

## Revisions

- v1 (2026-12-04): drafted from the map. The owner's ask fixed default refuse, every path with
  invitations, the ADR-218 mirror, passkey-signed Ops writes, one scope of 1 to 25 domains per
  approval, POST and DELETE, a staff read function and a migration seed of `langwatch.ai`
  (captain: the owner). Defaults taken under the standing rule to pick and log: `ADMIN_EMAILS`
  exact addresses pass; `SIGN_UP_ALLOWED_DOMAINS` counts as allowed; an invite to an existing
  account is allowed; the lease does not reach the list; no CLI command. Three challengers: the
  Ops write moved from ops into organization through a channel bound to `AuthApi`; the check
  moved before the open-mode early answer; the seed moved into the table's migration.
- v2 (2026-12-04), review of decisions 7 and 8: an Ops signature could be sent twice inside
  its five minutes, so `options` adds a nonce that `decide` claims once; the
  approval page and mail must show the change. Allowing a consumer mail provider or a public
  suffix is refused with the allowlist's own codes, through name checks shared with bans.
  Dissent kept: a hash over current state was proposed and rejected (it matches again after a
  remove). Captain: the agent, under the owner's standing rule to pick and log.
- v3 (2026-12-04), from the owner mid-build: "on license they can use it, and/or enterprise,
  that's compatible on selfhosted". The rule and its Ops section work on a self-hosted
  installation that holds a licence, through the platform licence gate SSO already uses
  (organization gains `LicensingApi` as a peer; licensing has no peers, so no cycle). Default
  taken: an unlicensed self-hosted installation keeps admitting plus addresses, so nobody
  without a licence loses sign-ups they have today. Agent Access stays Cloud only (ADR-202).
  Captain: the owner; the unlicensed default is the agent's pick, logged.
- v4 (2026-12-04), from writing the contract: the Ops ceremony moves back to the ops module.
  organization's contract cannot carry passkey schemas (auth-contract depends on
  organization-contract), and ops already depends on both. organization keeps the table, the
  rule, the list read and the single-use claim. Captain: the agent, logged.
- v5 (2026-12-04), from review before push: `isPlatformSsoLicensed` answers no when the licence
  store does not answer, which would admit plus addresses on a licensed installation while its
  store is down. licensing gains `getPlatformSsoLicence`, the same read that throws instead, and
  the rule asks it, so decision 2's "a failed read refuses" holds. Captain: the agent, logged.

- v6 (2026-12-04), from the owner: "do only gmail.com rules", then "all in same pr". Decision 10
  adds Gmail's dot, case and `googlemail.com` spellings of an existing account's mailbox to the
  same rule, in the same PR. Other providers' conventions (hyphen tags, subdomain addresses)
  stay out. Defaults taken: `googlemail.com` counts as Gmail (same mailboxes); an existing
  plus-tagged account counts as holding its mailbox. Captain: the owner; defaults the agent's.
- v7 (2026-12-04), from building decision 10: the Gmail refusal carries the holding account's
  stored address (`holderEmail`, oldest account first) for the sign-up-link door to mail, on that
  address's hourly budget so the inbox gets no more notices than a request for its own address
  would send; it never goes into an error, its message or its meta. Captain: the agent, logged.
- v8 (2026-12-04), from review before push: the settings refusal comes before the Gmail verdict,
  the link budget is keyed on the Gmail mailbox for every spelling, the lookup moves to the user
  module, and registration checks the address proof before the policy. Captain: the agent.
- v9 (2026-12-04), from review: invites and SCIM never tell whether a Gmail mailbox or a plus
  address has an account; plus invites refused by domain alone; Gmail spellings refused only at
  the sign-up doors after proof. Captain: the agent.
- v10 (2026-12-05), from the owner: "idea is not to banning the usage ... email+tag, we check if
  email exist, if so we denied, if not, we allow it, same for usage of dots in gmail" and "self
  hosted should waive this but they can still have it". One account per inbox replaces refusing
  plus addresses by domain; the list becomes an exemption; invitations and SCIM ask nothing; one
  refusal code; Cloud on, self-hosted opt-in with a licence through
  `SIGN_UP_RESTRICT_EMAIL_ALIASES`. Captain: the owner. Defaults the agent's: the list stays as an
  exemption; the setting needs a licence.
- v11 (2026-12-05), from the owner: "make the implementation event driven ... so when 2 accounts
  created same time don't clash or pass". Decision 11: organization settles every new account's
  inbox from user's created fact; the oldest account keeps it, a later one is refused as
  organization's fact and deactivated, and operators can reactivate it in Ops. This reverses the
  earlier "no automatic deactivation" line for new accounts only; existing accounts stay untouched.
  Defaults the agent's: the decision reads committed rows only, so it needs no lock or inbox
  aggregate; the actor is organization's existing system principal. The coordinator ruled the deactivation an outbox intent
  rather than a direct subscriber, since on the in-memory queue a send nested in user's recording
  never settled. Captain: the owner; design rulings the coordinator's.
- v11 rulings (2026-12-05): the owner exempts directory pushes (SCIM) by default, through an actor
  on user's created fact; the coordinator keeps user's API over `AuthApi.deactivateUser`, records
  user's fact on every retry, and refuses newer accounts after an `ADMIN_EMAILS` holder. From
  review: "directory accounts are never switched off" (owner), so `User.createdBy` stores who
  minted each account and the rule never refuses a holder SCIM created.
