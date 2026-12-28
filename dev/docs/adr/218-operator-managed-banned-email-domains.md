# ADR-218: Operators ban sign-up email domains at runtime, by hand or through an approved agent

**Date:** 2026-12-02

**Status:** Accepted

> One line: a platform operator bans a **domain** (and every subdomain) from the Ops screen, the
> organization module owns the **`BannedEmailDomain`** table and the sign-up check reads it, and
> an operator's agent may only **ban** the exact domains the operator approved with a passkey
> (ADR-202); unbanning stays in Ops.

## Context

- Sign-up refuses a throwaway domain from a list generated into the code plus a short file of
  reserved names (`reserved-email-domains.rules.ts`). Banning another domain, during an abuse
  wave, means a code change and a deploy.
- `organization` owns the sign-up policy (`SignUpPolicyService`, `SignUpPolicyRepository`), so it
  owns every query against anything that policy reads.
- ADR-202 gives an operator's agent one sanctioned way to act: a passkey-approved scope and a
  one-hour key. ADR-209 shows the pattern for a write that names its targets: the passkey hash
  covers the names and the route refuses anything else.
- `SignUpPolicyService` answers an open-mode, permanent address without a database read today.

## Decision

1. **One table, owned by `organization`.** `BannedEmailDomain` holds a lowercase domain (unique),
   an optional reason, who banned it and when. A listed domain bans itself and every subdomain.
   Rejects: a setting in the feature-flag store (no per-entry owner or history).
2. **Order of the check.** An address on a domain in `SIGN_UP_ALLOWED_DOMAINS` is the
   installation's own choice and passes this check; then the code floor (reserved names,
   generated throwaway list); then the table. A table match is refused as `disposable_email`,
   with the same message. The table applies whatever `SIGN_UP_DISPOSABLE_EMAILS` says: an
   operator's ban is not the throwaway setting.
3. **One indexed read per sign-up.** The open-mode fast path reads the table, once, by the
   domain and its parents. If the read fails the sign-up is refused (fail closed) and the error
   is logged; sign-up is once per account, so the cost is accepted.
4. **Operations on `OrganizationApi`.** `listBannedEmailDomains`, `banEmailDomain`,
   `unbanEmailDomain`. tRPC procedures declare `.withPermission("ops:manage", { at: "platform" })`
   (`ops:view` for the list). Audit is declared, never hand-written. Refused with a coded
   `HandledError`: a malformed domain, a bare suffix (`com`), a duplicate, an unknown domain on
   unban.
5. **Ops screen.** A "Banned email domains" page beside Operators in `modules/ops/browser`:
   list, add with an optional reason, remove with a confirmation. It calls the organization
   client; ops owns no table.
6. **Agent access follows ADR-202 and ADR-209.** A staff-access scope `signup:ban-domain` with a
   door permission. The request carries the exact `bannedDomains` (strict refinement); the
   passkey hash covers them; the approval page shows them; the route refuses any other body and
   ends the session before it runs, so one approval is one write. The agent may ban and read
   (`STAFF_ACCESS_FUNCTIONS`); it may not unban, because a ban is the safe direction and an
   unban reopens the door. The CLI gains a `langwatch ops` command that mirrors `ops/suspend`.
7. **Existing accounts are untouched.** A ban stops new sign-ups only; suspending an account is
   ADR-209.
8. **No real domains in the repo.** Specs and tests use reserved example names only.

## Constants

| Name            | Value                                       | Purpose                             |
| --------------- | ------------------------------------------- | ----------------------------------- |
| Table           | `BannedEmailDomain`                         | the operator list                   |
| Permission      | `ops:manage` / `ops:view`, `at: "platform"` | who may change / read               |
| Scope           | `signup:ban-domain`                         | the agent's approved write          |
| Door permission | `opsBanDomain:create`                       | the agent route's declared door ask |
| Ops function    | `signup.banned_domains`                     | the agent's read of the list        |
| Refusal reason  | `disposable_email`                          | same message as a throwaway domain  |

## Invariants

| Invariant                                    | Meaning                            | Test anchor                                                                                             |
| -------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A subdomain of a banned domain is refused    | match on the domain or any parent  | unit: rule over `a.b.banned.example`                                                                    |
| A look-alike is admitted                     | `notbanned.example` is not banned  | unit                                                                                                    |
| The table applies with throwaway refusal off | decision 2                         | unit: policy with `refuseDisposableEmails` false                                                        |
| A read failure refuses                       | fail closed                        | unit: repository throws                                                                                 |
| An agent bans only what was signed           | body must equal the approved names | integration: approve `a.example`, post `b.example` refused; second post on the session refused as ended |
| An agent cannot unban                        | no scope or route                  | integration                                                                                             |
| A non-operator is refused                    | declared permission                | integration on the tRPC door                                                                            |

## Assumptions

| Assumption                                             | What breaks if false                                         |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| Sign-up volume is low enough for one indexed read each | latency on sign-up; add a short in-process cache             |
| Every sign-up path goes through `checkSignUp`          | a path would bypass the table (spec asserts the shared hook) |
| `ops:manage` at platform scope is the operator grant   | the permission name changes with authz                       |

## Gates

| Path                                   | Reversible?                   | Blast radius                 | Gate                                             |
| -------------------------------------- | ----------------------------- | ---------------------------- | ------------------------------------------------ |
| Migration creating `BannedEmailDomain` | no (rollback keeps the table) | small, additive              | `IF NOT EXISTS`, IRREVERSIBLE header, reviewed   |
| Sign-up check reads the table          | yes                           | large: every sign-up         | unit and integration tests; fail closed asserted |
| Operator ban / unban                   | yes (unban)                   | medium: refuses new sign-ups | declared permission, audit row                   |
| Agent ban through staff access         | yes (operator unbans)         | medium                       | passkey over exact names, one-write session      |

## Schema

```prisma
model BannedEmailDomain {
  id         String   @id @default(nanoid())
  domain     String   @unique // lowercase, no leading dot, never a bare suffix
  reason     String?
  bannedById String   // the operator, or the operator who approved the agent
  via        String   @default("ops") // "ops" or "agent"
  staffAccessRequestId String? // the approved request an agent's ban ran under
  createdAt  DateTime @default(now())
}
```

## Rejected alternatives

- Feature-flag store: no history, no owner.
- A table in `ops`: sign-up policy is `organization`'s; a second owner would read it across modules.
- An unban for agents: reopens the door on an injected prompt.
- A standing admin key for agents: ADR-202 refuses it.
- Fail open on a read error: an attacker could aim at the failure.

## Consequences

- Positive: an operator or their approved agent stops an abuse wave in minutes, with a record.
- Negative: one read per sign-up; a mistaken ban refuses real people until unbanned.
- Neutral: the code floor stays; a banned domain is not removed from the generated list.

## Open questions

- Wildcard or pattern bans (owner: operators, after the first use).

## Revisions

- v1 (2026-12-02): drafted from the map; the challenger's objection that approval did not name
  the domain became decision 6; table-versus-setting and fail-closed are defaults taken under
  the standing rule to pick and log, pending the owner's yes.
- v2 (2026-12-02): Accepted on the owner's "go". Built as: `findBannedEmailDomains`,
  `banEmailDomains` (1 to 25 domains, all or none, so one agent approval is one write) and
  `unbanEmailDomain` (ADR-146 verbs); the row also records `via` and the staff access request, so
  the Ops page shows how a ban arrived; the agent's read is the ops function
  `signup.banned_domains`, which answers the operator's user id, never an email; the door
  permission is `opsBanDomain:create`. As with a throwaway domain, an invited address and an
  address in `ADMIN_EMAILS` are still admitted on a banned domain.
- v3 (2026-12-03), from review: an agent's approval request is checked when it is created, by
  the same normaliser the ban uses (now in the organization contract): a name that is not a
  domain, a bare or public suffix (`com`, `co.uk`) or a domain already banned is refused with the
  ban's own code before anyone is asked, so no approval is spent on a ban that would be refused.
  The request signs and the approval page shows the names as they will be stored (`*.a.example`
  becomes `a.example`). An Ops ban refuses the same public suffixes.
- v4 (2026-12-03), from review: a consumer mail provider (identity's `isPublicEmailDomain`, such
  as `gmail.com`) is refused with `banned_email_domain_mail_provider` on the Ops ban, the agent's
  request and the ban itself; a look-alike such as `spam-gmail.com` can still be banned, and Ops
  has no override. An agent's ban skips a signed domain an operator banned in Ops meanwhile and
  bans the rest, so the approval is not spent. The other operators' approval mail names the
  domains. The public-suffix guard covers common suffixes only, a hand-kept list rather than the
  full Public Suffix List: a safety net on an operator-only, reversible action, not a boundary.
  Renumbered from 210, which main took for credential lineage.
- v5 (2026-12-03), review follow-ups: a failed read still fails the sign-up closed, now as an
  unknown error with its trace rather than a `disposable_email` refusal, and only after the
  `ADMIN_EMAILS` and invitation exemptions have answered. Unban looks a row up by
  its stored name without the ban's refusals. An agent's ban skips a listed domain in the write
  itself and answers which were already banned; operator emails come from `UserApi`, and a
  Unicode domain is stored and matched in its UTS-46 ASCII form.
- v6, a time-boxed lease: decision 6's one-approval-one-ban rule holds for `signup:ban-domain`.
  The scope `ops:lease` bans domains call after call on one approval, through the same route and
  door permission, only domains no established, shared or paying account uses, at most 12 an
  hour; it never unbans. ADR-219 decides it.
