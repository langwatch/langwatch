# ADR-221: Plus-addressed sign-ups need an allowlisted domain, which operators manage at runtime

**Date:** 2026-12-04

**Status:** Accepted

> One line: a new account whose address holds a **plus tag** (`name+tag@domain`) is refused unless
> its domain or a parent is on the **`PlusAddressDomain`** allowlist that organization owns; every
> account-creation path and every invitation asks **one rule**, and operators change the list from
> Ops with a **passkey** or through an agent whose passkey-approved request names the domains
> (ADR-202, ADR-218).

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

1. **One rule, in organization.** `isPlusAddress` (the local part, before the last `@`, holds a
   `+`) and the allowlist read by the domain and every parent (`bannedDomainCandidates`, reused)
   live in `PlusAddressPolicyService`. Matching is on the trimmed, lowercase, UTS-46 ASCII form.
   A plain address never reads the table. A failed read refuses (fail closed) and logs.
2. **Default refuse on Cloud and on a licensed self-hosted installation, no setting.** There is
   no flag or environment variable. The rule applies where licensing's platform gate answers yes
   (`LicensingApi.getPlatformSsoLicence`: always on Cloud; on a self-hosted installation, a valid
   instance or organization licence; it throws when the licence store does not answer, where
   `isPlatformSsoLicensed` would deny). An unlicensed self-hosted installation admits plus
   addresses as before, and its Ops section says so. The gate is asked only for a plus address;
   a failed read refuses. A domain listed in `SIGN_UP_ALLOWED_DOMAINS` counts as allowlisted: the
   installation named it as its own.
3. **First in `checkSignUp`.** The plus check runs before every other branch, including the
   open-mode early answer. Only an exact `ADMIN_EMAILS` address passes it. A pending invitation
   and a governing SSO connection no longer admit a plus address off the allowlist: the hook
   never skips a `plus_address` refusal. Rejects: placing it after the open fast path (it would
   never run on the default installation).
4. **Every path.** The five `checkSignUp` callers carry the new reason unchanged. SCIM asks
   `OrganizationApi.checkPlusAddressSignUp` before minting a user and answers a SCIM 400 with
   the reason. Invitations are refused when created, in `OrganizationInvitationsService.create`
   and `.createPaymentPending`, where every invitation branch meets. Invitations and SCIM ask the
   plus tag alone (`PlusAddressPolicyService.checkPlusAddress`): a plus address off the allowlist
   is refused by its domain whether or not it has an account, and no account is read, so neither
   tells whether an address has one. An exact `ADMIN_EMAILS` address passes on every path, SCIM
   included, and `SIGN_UP_ALLOWED_DOMAINS` entries are matched in their ASCII form. Existing
   accounts are never re-checked.
5. **The refusal reads like the throwaway refusal.** Sign-up: reason `plus_address`, handled
   error `auth_sign_up_plus_address` (403), with its own words in the presentation registry and a
   stable sign-in error code for the `?error=` screens. Invitation: `invite_plus_address_refused`
   (422) naming the domain.
6. **The table.** `PlusAddressDomain`, owned by organization, platform-wide like
   `BannedEmailDomain`: domain (unique), optional reason, who allowed it (null for the seed),
   `via` (`ops`, `agent`, `seed`), the staff access request an agent's write ran under, when.
   The migration that creates it inserts `langwatch.ai` (`via: seed`) with `ON CONFLICT DO
NOTHING`, so the seed lands with the table and no release serves an empty list.
7. **Ops: list, allow, remove, each passkey-signed once.** A section on the Banned email domains
   page. organization's tRPC `plusAddressDomains.find` (`ops:view`) answers the list and whether
   the rule is enforced here. The ops module serves the ceremony, `opsPlusAddressDomains.options`
   and `.decide` (`ops:manage`): `options` hashes the change (`allow` or `remove`), the domains as
   stored, the reason, an issued moment and a random nonce, and asks `AuthApi` for assertion
   options; the operator signs; `decide` verifies the signature within five minutes and calls
   `OrganizationApi.changePlusAddressDomains` with the nonce, which organization claims once
   (Redis, set-if-absent, ten minutes; a failed claim refuses) before it writes. A replayed
   signature is refused even when the list looks as it did when signed. Rejects: the ceremony in
   organization (its contract would need auth's passkey schemas, and auth's contract depends on
   organization's: a package cycle), an unsigned mutation (ADR-218's ban shape; adding opens
   sign-ups) and a hash over current state alone (allow, remove, replay the allow matches again).
8. **Agent Access: one scope, one write per approval.** `signup:allow-plus-domain`, approved
   alone, names 1 to 25 domains and the change (`allow` or `remove`); the passkey hash always
   covers both, and the approval page and the other operators' mail show the change beside the
   domains. `POST /api/staff-access/ops/plus-address-domains` allows and `DELETE` removes; each
   refuses a body naming other domains or a method other than the signed change, writes its trail
   row and ends the session before it runs, and writes the domains stored on the request, never
   the body. Door permission `opsPlusDomain:manage`, answered for this scope alone. The request
   is checked when created by the same normaliser the write uses, so no approval is spent on a
   domain the write would refuse. The lease (ADR-219) does not reach it.
9. **Staff read.** Ops function `signup.plus_address_domains` lists the allowlist with who, when
   and how, answering user ids, never emails.
10. **Gmail spellings of one mailbox.** Gmail ignores dots and case in the name and serves
    `googlemail.com` as `gmail.com`, so one Gmail inbox has many spellings. A new account on
    `gmail.com` or `googlemail.com` is refused with `auth_sign_up_gmail_alias` when an existing
    account holds the same mailbox: name lowercased, cut at the first `+`, dots removed, domain
    `gmail.com`. Only Gmail: on every other domain a dot is part of the name. The same rule
    service answers it, after the plus check, at every sign-up door decision 3 names, with the
    same licence gate and fail-closed read. Before the address is proven, the sign-up link request
    does not say an account exists (ADR-117): it answers as for a new address and mails the
    holding account's stored address, which is the same inbox; the doors after proof refuse.
    Invitations and SCIM never ask the Gmail rule, so neither tells whether a mailbox has an
    account: an invitation to such a spelling is sent and its acceptance meets the sign-up doors,
    which refuse after proof; a directory push mints the account its identity provider names.
    The lookup is a `UserApi` operation (user owns `User`), a full scan of `User` per Gmail
    check; an expression index, in the user module, is a follow-up if sign-up volume needs it. The
    installation's own settings answer first, and every Gmail address spends its sign-up link
    budget on its mailbox, so neither the answer nor the budget tells a held mailbox apart.

## Constants

| Name              | Value                                                      | Purpose                           |
| ----------------- | ---------------------------------------------------------- | --------------------------------- |
| Table             | `PlusAddressDomain`                                        | the allowlist                     |
| Seeded domain     | `langwatch.ai`                                             | our own team keeps plus addresses |
| Refusal reason    | `plus_address`                                             | `SignUpRefusalReason`             |
| Sign-up error     | `auth_sign_up_plus_address`, 403                           | the sign-up refusal               |
| Invitation error  | `invite_plus_address_refused`, 422                         | the invite refusal                |
| Permission        | `ops:view` / `ops:manage`, `at: "platform"`                | read / signed write               |
| Signed-write TTL  | 5 minutes                                                  | the Ops ceremony                  |
| Nonce claim       | Redis set-if-absent, 10 minutes                            | one use per Ops signature         |
| Scope             | `signup:allow-plus-domain`                                 | the agent's approved write        |
| Domains per write | 1 to 25                                                    | one approval                      |
| Door permission   | `opsPlusDomain:manage`                                     | the agent routes                  |
| Routes            | `POST`/`DELETE /api/staff-access/ops/plus-address-domains` | agent write                       |
| Ops function      | `signup.plus_address_domains`                              | the agent's read                  |

## Invariants

| Invariant                                                               | Meaning                      | Test anchor                                          |
| ----------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------- |
| A plus address off the list is refused on the default installation      | decision 3                   | unit: policy, open mode, no allowed domains          |
| A subdomain of an allowed domain is admitted, a look-alike is not       | parent match                 | unit: rule                                           |
| Case does not matter                                                    | lowercase before matching    | unit: `Sam+QA@LangWatch.AI`                          |
| An unlicensed self-hosted installation admits a plus address            | decision 2                   | unit: gate answers no                                |
| A licensed self-hosted installation refuses one off the list            | decision 2                   | unit: gate answers yes                               |
| A pending invitation does not admit a plus address                      | decision 3                   | unit: policy                                         |
| A governing SSO connection does not admit one                           | decision 3                   | unit: hook                                           |
| SCIM refuses before minting                                             | decision 4                   | unit: provisioning service                           |
| An invite to a plus address off the list is refused                     | both branches                | unit: invitations service                            |
| An existing account is untouched                                        | no re-check                  | unit: policy only on create                          |
| Invites and SCIM read no account                                        | decisions 4, 10              | unit: invitations service, policy; installation test |
| A read failure refuses                                                  | fail closed                  | unit: repository throws                              |
| An Ops write needs a fresh signature over exactly it                    | decision 7                   | unit: other domain, other change, expired refused    |
| An agent writes only what was signed, once                              | decision 8                   | integration: mismatch refused, second call revoked   |
| An Ops signature works once                                             | decision 7                   | unit: allow, remove, replay the allow refused        |
| The approval shows the change                                           | decision 8                   | integration: page and mail name allow or remove      |
| A domain that is not one, a public suffix or a mail provider is refused | shared name checks with bans | unit: contract                                       |
| The seed is there once                                                  | `ON CONFLICT DO NOTHING`     | repo integration                                     |
| A Gmail spelling of an existing account's mailbox is refused            | decision 10                  | unit: policy; repo integration for the lookup        |
| A dot stays part of the name off Gmail                                  | decision 10                  | unit: policy                                         |

## Assumptions

| Assumption                                                              | What breaks if false                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Every account creation goes through `checkSignUp` or SCIM               | a new door would bypass the rule; the spec lists paths                    |
| Enterprise identity providers rarely issue plus addresses               | such an organization's people are refused until allowed                   |
| The platform licence gate answers yes on Cloud and with a valid licence | the rule would be off where it should be on, or on where nobody bought it |

## Gates

| Path                                  | Reversible?                   | Blast radius         | Gate                                                     |
| ------------------------------------- | ----------------------------- | -------------------- | -------------------------------------------------------- |
| Migration creating the table and seed | no (rollback keeps the table) | small, additive      | IF NOT EXISTS, ON CONFLICT, IRREVERSIBLE header, review  |
| StaffAccessRequest columns            | no                            | small, defaulted     | IF NOT EXISTS, constant defaults                         |
| Sign-up and invite refusal            | yes (allow the domain)        | large: every sign-up | unit per path, default-settings test, fail closed tested |
| Ops signed write                      | yes                           | medium               | declared permission, signature tests                     |
| Agent write                           | yes (operator reverses)       | medium               | passkey over exact names and change, one-write session   |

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
- A feature flag: the ask is default refuse.

## Consequences

- Positive: each mailbox maps to one account unless its domain is allowed; our team keeps plus
  addresses on `langwatch.ai`.
- Negative: a person whose only address is a plus address on another domain must ask an operator.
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
