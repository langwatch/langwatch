# ADR-006: A release flag turns the weekly digest on, one organization at a time

**Status:** Accepted (2026-12-09)

**Behavioural contract:** [Weekly digest emails](../specs/digest.feature), "Released to one
organization, only its members are sent to"

**Amends:** [ADR-002](./002-per-organization-email-for-everyone.md): the operator's `armed` switch
is gone. There is still no per-organization enrolment.

## Context

ADR-002 sent the digest to every organization once an operator armed one global switch through a
staff tRPC call. The product owner wants it live for LangWatch's own organization first, then for
everyone, and the way every other rollout works: a release flag, switched on per organization from
the operator store, with no code change and no staff API call.

## Decision

- **One release flag.** `release_weekly_digest_enabled` (feature-flag registry, `PRODUCT`, off by
  default) is the only thing that turns the digest on for an organization. Digest takes
  `FeatureFlagApi` as a peer and reads `isEnabled(flag, { kind: "organization", organizationId })`.
- **Read twice.** The weekly plan walks every organization and asks a plan only for those the flag
  is on for. Each send reads it again when handled, so switching the flag off stops that
  organization's emails not yet sent. A flag store that cannot be read resolves to off for that read: an
  organization read as off when the week is planned waits for the next week, and a send read as off
  is skipped, not retried.
- **The `armed` switch is removed, not kept as an emergency stop.** Its column defaults to false
  and means "off", so a stop that does not need flipping to start would have to read false as
  "running": that changes what every existing row means. The flag is already the stop: an
  operator turns off the organization's rule in the operator store, or sets
  `RELEASE_WEEKLY_DIGEST_ENABLED=0` for every organization at once, and a store that cannot be read
  resolves to the default, off. `setArmed` (API and tRPC) is gone; `DigestSettings` keeps only `lastPlannedWeek`.
- **Staff tests ignore the flag**, as they ignored arming, so a test can come before a release.

## Consequences

- The weekly plan now runs every Monday from deploy and marks the week planned, released
  organizations or not. An organization released after its week is planned starts with the next
  Monday's email; before, arming mid-week sent last week at once.
- The walk reads the flag once per organization each week. That is the cost of planning with no
  organization released, where before a disarmed plan stopped at once.
- `DigestSettings.armed` stays in the schema, unread, to drop in a later migration; the row still
  holds `lastPlannedWeek`.
