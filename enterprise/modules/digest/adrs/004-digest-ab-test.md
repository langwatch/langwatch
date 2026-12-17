# ADR-004: The weekly digest is an A/B test of two versions

**Status:** Accepted (2026-11-28)

**Behavioural contract:** [Weekly digest emails](../specs/digest.feature), "The A/B test"

**Amends:** [ADR-003](./003-one-feed-email.md) (one template becomes two, by person)

## Context

ADR-003 replaced the old per-person template pick with one feed email. Before rolling the feed out
to everyone, the product owners want to know whether it earns more clicks than the old "simple
stats" email: one project's week in numbers. That needs a stable split, eligibility that does not
differ between the halves, and clicks that can be counted per version.

## Decision

- **Arm by person.** `digestArm({ userId })` (`rules/digest-arm.rules.ts`): the first byte of the
  user id's SHA-256, even for `simple-stats`, odd for `feed`. Stable across weeks and organizations,
  with nothing stored.
- **Version A is `digest-traces-week`**, the old traces template restored on today's frame: the
  reader's busiest visible project this week (the same project as the feed's traces row), its
  traces against last week, errors, cost, tokens, p50 and p95 latency, top three models and the
  pass rates of up to three evaluators (custom ones together). The old 1,000-trace floor is gone.
  Its footer is the feed's role-neutral reason. No text asks the reader to sample traces.
- **Version B is `digest-week`**, the feed of ADR-003 with this change's copy: the plan row offers
  only Upgrade, second lines are shorter, and the New chip is solid.
- **One eligibility.** A person is sent anything only when the feed would be sent. Then a
  `simple-stats` person with a traced visible project gets A; everyone else gets B.
  `DigestSend.templateId` records the version that went out.
- **Weekly send only.** The arm picks the version only in the weekly send. A staff test sends
  the version staff choose (amendment below), whatever the person's arm, and tags its links
  `utm_campaign=weekly-digest-test`, so a staff click counts for neither version.
- **Clicks via UTM tags.** Every link into the app in both versions of the weekly send carries
  `utm_source=langwatch&utm_medium=email&utm_campaign=weekly-digest`, then
  `utm_content=<templateId>` (which email it was) and `utm_term=<arm>` (`simple-stats` or
  `feed`) (`withDigestTags`, `rules/digest-email.rules.ts`), keeping any query and #fragment. The
  unsubscribe and email-preferences links carry none. PostHog's pageview already records the URL,
  so no tracking code was added.

## Consequences

- A `simple-stats` person with no traced project gets the feed, so fewer than half of all sends
  are version A. Compare the arms by `utm_term`, clicks per person sent, only within
  `utm_campaign=weekly-digest`, so that person still counts for A; `utm_content` says which
  email the click came from. Staff test sends carry the `utm_term` of the version tested, not the
  member's arm, so the campaign filter leaves them out.
- A person's arm never changes; a rerun with fresh halves hashes a salt with the id.
- The mail studio's Weekly digests tab shows A beside B.
- Out of scope: tracked redirects (links stay direct) and a metrics view of the split.

## Amendment 2026-12-12: staff tests choose the version

The owner reviews every version before it goes out, so a staff test now chooses it: `auto` (the
feed the person would get), `every-row` (the feed, every row with data) or `stats` (version A,
`digest-traces-week`). A `stats` test needs the feed's eligibility and a traced visible project,
as the weekly send does, but never falls back to the feed: without one it is refused as nothing to
send, reported as skipped. Delivery to the operator or the person, the [Test] subject, the test
campaign and the unwritten `DigestSend` row are unchanged. The owner's agent endpoint (ADR-005)
still sends only what the owner would get. A staff-access `digest.send_test` call may now ask
up to three tests, one per version, so at five calls an hour an organization's ceiling goes from
10 to 15 test emails an hour, each only to the member's own address.
