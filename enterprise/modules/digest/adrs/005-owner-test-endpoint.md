# ADR-005: An agent sends the owner their own test digests

**Status:** Accepted (2026-11-30)

**Behavioural contract:** [Weekly digest emails](../specs/digest.feature), "The owner's agent
endpoint"

## Context

Staff test sends exist only as tRPC procedures behind `ops:manage`, reached from a signed-in
browser session. The product owner reviews each copy change by reading their own test digests, and
wants an agent to send them without a staff session: after a deploy, or when asked. Handing an
agent a staff session, or an `ops:manage` grant, would let it send any test to anyone.

## Decision

- **One internal route.** `POST /api/internal/digest/owner-tests`
  (`transport/digest-internal.rest.ts`), literal, no `/api/v1` twin, hidden from the API docs. It
  takes no input and answers `DigestMyTests`, as "Send me my digests" does.
- **A bearer is the whole gate.** The route names the `internal_secret` credential, which digest
  binds to its own door: `BearerIdentity` over the optional `DIGEST_AGENT_SECRET`, as Langy's
  internal routes do with `LANGY_INTERNAL_SECRET`. Credential bindings are per module mount, so
  the name does not collide with Langy's or ops's. With the secret unset the door answers every
  caller 404, as if the route were not there.
- **The recipient is fixed by config.** `DIGEST_OWNER_EMAIL` names the one account; the route has
  no way to name another. `DigestApi.sendOwnerTests` finds that account by address and calls
  `sendMyTests` with its id. It skips `admitManager` on purpose: what the bearer grants is only
  "mail the owner their own test digests".
- **Fails closed.** No `DIGEST_OWNER_EMAIL`, or no account with it, refuses with
  `digest_owner_unavailable` (503) and mails no one.
- **Rate limited.** Five calls per fixed hour across every caller, counted on digest's call
  counter before anything is read; past it, `digest_owner_tests_rate_limited` (429). A counter
  that fails fails the call.
- **Audited.** Each call records `digest.ownerTests`.

## Consequences

- The mails are ordinary staff test sends: subject marked [Test], no `DigestSend` row, and links
  tagged `utm_campaign=weekly-digest-test` (ADR-004), so the A/B comparison, which reads only
  `utm_campaign=weekly-digest`, is unaffected.
- A leaked secret can mail the owner at most five sets of test digests an hour, and nothing else.
- Rotating the secret is setting a new `DIGEST_AGENT_SECRET` on the API process and the agent.
