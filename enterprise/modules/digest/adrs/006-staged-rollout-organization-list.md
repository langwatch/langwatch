# ADR-006: The arm switch can name the organizations a staged rollout sends to

**Status:** Accepted (2026-12-09)

**Behavioural contract:** [Weekly digest emails](../specs/digest.feature), "Armed for a list of
organizations, only those are sent to"

**Amends:** [ADR-002](./002-per-organization-email-for-everyone.md), for the arm switch only. There
is still no per-organization enrolment.

## Context

ADR-002 made the digest go to every organization once an operator arms it. The product owner wants
it live for LangWatch's own organization first, then for everyone. With one switch the only choices
are no one or everyone.

## Decision

- **An optional list on the switch.** `DigestSettings` gains `organizationIds`: null is every
  organization, as before; a list limits the armed send to those organizations. Stored as
  `DigestSettings.armedOrganizationIds` (`TEXT[]`, default empty), where empty reads back as null,
  since a Postgres list has no null.
- **One call sets the whole switch.** `setArmed({ armed, organizationIds? })`, the same staff
  mutation, `ops:manage`. A call that names no list arms for everyone, whatever list was set before.
  An empty list is refused by the input schema, so "everyone" is never written by accident as `[]`.
- **The plan walks every organization and skips the unlisted.** `armedFor` (`rules/digest-rollout.rules.ts`)
  decides each organization of the walk, so a listed id no organization has is never met and is
  ignored. Each send checks the list again when handled, so narrowing the list drops sends already
  asked for the organizations left out.
- **Not a cohort.** The list belongs to the kill switch and is cleared by the next call that names
  none; it is not the enrolment ADR-002 removed.

## Consequences

- Widening the list after a week is planned does not send that week to the newly listed
  organizations: the week is already marked planned, so they start the next week.
- Re-arming after a disarm must restate the list; a bare `{ armed: true }` reaches everyone.
- There is no Cloud admin control for the switch; operators call the tRPC mutation `digest.setArmed`.
