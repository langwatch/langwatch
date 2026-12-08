# ADR-227: Operators allow a domain the throwaway list wrongly refuses, at runtime

**Date:** 2026-12-08

**Status:** Proposed

**Revisions:** v1 (8 Dec 2026). A challenge before review added decision 3 (the screening reads
the same answer; invite-only still applies) and the shared-parent refusal in decision 5.

> One line: a platform operator **allows** a domain (and its subdomains) from the Ops screen when
> the generated throwaway list refuses it wrongly; the organization module owns the
> **`AllowedEmailDomain`** table, the sign-up check reads it only when the generated list matched,
> and the sign-up screening read the same answer, and an operator's ban, the reserved names,
> invite-only and the installation's own settings still win.

## Context

- Sign-up refuses a domain on the generated throwaway list (`disposable-email.rules.ts`), which
  merges two community lists. The larger one also carries real organisations. The refresh now
  leaves out domains whose mail a paid provider receives (fix for the list itself), but any list
  stays wrong somewhere, and today the only remedy for one person is a code change and a deploy.
- ADR-218 gave operators a runtime **ban** (`BannedEmailDomain`). An Ops unban removes a ban but
  cannot override the generated list, so an operator who sees a real customer refused has no
  button to press.
- `SIGN_UP_ALLOWED_DOMAINS` already passes the throwaway check, but it is a deploy-time setting
  for an installation's own domains, not a per-case operator decision with a reason and a record.

## Decision

1. **One table, owned by `organization`.** `AllowedEmailDomain` holds a lowercase domain
   (unique), a required reason, who allowed it and when. It allows the domain and every
   subdomain. A separate table from `BannedEmailDomain`, so each row means one thing.
2. **Order of the check**, first match wins:
   1. `SIGN_UP_ALLOWED_DOMAINS` (the installation's own domains): admit.
   2. An operator's ban (ADR-218): refuse. A ban beats an allow.
   3. Reserved names that can never receive mail: refuse. An allow cannot reopen them.
   4. **An operator's allow: admit**, skipping the generated list.
   5. The generated throwaway list: refuse as `disposable_email`.
3. **One answer for "is this throwaway", read by both checks.** The policy's `checkSignUp` and
   the sign-up screening's facts (ADR-223, `readScreeningFacts`, its `throwaway_domain` fixed
   rule) ask the same function, which counts the allow. An allowed domain is never `throwaway`
   to the screening, so enforce mode does not refuse it and watch mode does not record a refusal.
   An allow skips only the throwaway list: `SIGN_UP_MODE` (invite-only), the ban and every other
   screening rule still apply.
4. **No extra read for a normal sign-up.** The table is read only when step 5 would refuse, once,
   by the domain and its parents. A failed read refuses (fail closed, as ADR-218) and is logged.
5. **An allow must override something, and only that.** Allowing a domain the generated list does
   not refuse is refused (`not_on_throwaway_list`), and so is allowing a banned domain
   (`domain_is_banned`). Allowing a domain under which the list carries other entries (a shared
   registrar such as `co.cc` has dozens) is refused (`parent_of_listed_domains`): the operator
   allows the exact domain the person holds instead, so one allow reopens one organisation.
   Banning an allowed domain is permitted and wins (step 2), so an old allow never slows down
   the response to an abuse wave.
6. **Operations on `OrganizationApi`.** `listAllowedEmailDomains`, `allowEmailDomain`,
   `disallowEmailDomain`. tRPC procedures declare `.withPermission("ops:manage", { at: "platform" })`
   (`ops:view` for the list). Audit is declared, with the reason. Refused with a coded
   `HandledError` for a malformed domain, a bare suffix, a duplicate, or decision 5.
7. **Ops screen.** A second section on the Banned email domains page: "Allowed despite the
   throwaway list", with list, add (domain plus a required reason) and remove. Adding shows
   which list entry it overrides.
8. **People only, no agent path.** An allow is the unsafe direction (like an unban in ADR-218),
   so no staff-access scope may write it; an agent may read the list through an ops function.
9. **The generated list is untouched.** An allow lives at runtime, so a list refresh never undoes
   it, and the refresh tool does not read the table.
10. **No real domains in the repo.** Specs and tests use reserved example names only.

## Constants

| Name          | Value                                                                   | Purpose                               |
| ------------- | ----------------------------------------------------------------------- | ------------------------------------- |
| Table         | `AllowedEmailDomain`                                                    | the operator's overrides              |
| Permission    | `ops:manage` / `ops:view`, `at: "platform"`                             | who may change / read                 |
| Ops function  | `signup.allowed_domains`                                                | the agent's read of the list          |
| Refusal codes | `not_on_throwaway_list`, `domain_is_banned`, `parent_of_listed_domains` | decision 5                            |
| Reason        | required, 3 to 500 characters                                           | why, on the page and in the audit row |

## Invariants

| Invariant                                                   | Test anchor                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| An allowed domain on the generated list is admitted         | unit: policy over a listed example domain                                                           |
| Its subdomain is admitted too; a look-alike is not          | unit                                                                                                |
| A ban beats an allow                                        | unit: ban an allowed domain, the sign-up is refused                                                 |
| A reserved name stays refused whatever is allowed           | unit                                                                                                |
| The screening does not count an allowed domain as throwaway | unit: `readScreeningFacts` then `screenByRules` in enforce mode, not refused, no `throwaway_domain` |
| An allow does not skip invite-only                          | unit: invite-only refuses an allowed, uninvited address                                             |
| A shared parent cannot be allowed                           | unit: allowing a listed parent with listed children is refused                                      |
| A normal sign-up reads no allow table                       | unit: repository spy not called for an unlisted domain                                              |
| A failed read refuses                                       | unit: repository throws                                                                             |
| A non-operator cannot allow                                 | integration on the tRPC door                                                                        |
| No agent can allow                                          | integration: no scope or route                                                                      |

## Gates

| Path                                    | Reversible?                   | Blast radius                | Gate                                            |
| --------------------------------------- | ----------------------------- | --------------------------- | ----------------------------------------------- |
| Migration creating `AllowedEmailDomain` | no (rollback keeps the table) | small, additive             | `IF NOT EXISTS`, IRREVERSIBLE header, reviewed  |
| Sign-up check reads the table           | yes                           | large: every listed sign-up | unit tests on the order; fail closed asserted   |
| Operator allow / disallow               | yes (disallow)                | medium: admits one domain   | declared permission, required reason, audit row |

## Schema

```prisma
model AllowedEmailDomain {
  id          String   @id @default(nanoid())
  domain      String   @unique // lowercase, no leading dot, never a bare suffix
  reason      String
  allowedById String   // the operator
  createdAt   DateTime @default(now())
}
```

## Rejected alternatives

- A `rule` column on `BannedEmailDomain`: one table meaning two opposite things, and a rename.
- Unban overrides the list: an unban means "remove my ban", and mixing the two loses that.
- Edit the generated list by hand: a refresh would undo it, and it needs a deploy.
- `SIGN_UP_ALLOWED_DOMAINS` for this: deploy-time, no reason or record.
- An agent path: an allow reopens a door on an injected prompt.

## Consequences

- Positive: a real person wrongly refused is let in within minutes, with a reason and a record,
  and the next list refresh cannot undo it.
- Negative: one more table and Ops section; a mistaken allow admits throwaway sign-ups on that
  domain until removed (the ban still stops it).
- Neutral: Laze, which ported the same list, takes the same design in its auth module.

## References

- ADR-218 (operator bans), ADR-223 (sign-up screening), ADR-202 (staff access),
  `specs/auth/sign-up-disposable-email.feature`
- langwatch/langwatch#10443 (the refresh leaves real domains out of the list)
