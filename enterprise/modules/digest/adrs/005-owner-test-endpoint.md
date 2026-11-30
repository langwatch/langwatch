# ADR-005: An agent sends the owner their own test digests

**Status:** Accepted (2026-11-30)

**Behavioural contract:** [Weekly digest emails](../specs/digest.feature), "The owner's agent
endpoint"

## Context

Staff test sends exist only as tRPC procedures behind `ops:manage`, reached from a signed-in
browser session. The product owner reviews each copy change by reading their own test digests, and
wants an agent to send them without a staff session: after a deploy, or when asked. Handing an
agent a staff session, or an `ops:manage` grant, would let it send any test to anyone. The
deployment already has an operator key for ops functions, `LANGWATCH_OPS_API_KEY`, which the
ClickHouse EXPLAIN route (`/api/ops/clickhouse/explain`) answers behind.

## Decision

- **One route among the ops functions.** `POST /api/ops/digest/owner-tests`
  (`transport/digest-ops.rest.ts`), literal, no `/api/v1` twin, hidden from the API docs. It
  takes no input and answers `DigestMyTests`, as "Send me my digests" does.
- **The ops operator key is the whole gate.** The route names the `internal_secret` credential,
  which digest binds to its own door: `BearerIdentity` over `LANGWATCH_OPS_API_KEY`, the key the
  EXPLAIN route's door compares. Digest's config picks ops's own `opsConfig.apiKey` leaf rather
  than declaring the variable again, so it keeps one owner and the boot admits both claims; no new
  secret is added. Credential bindings are per module mount, so the name does not collide with
  ops's. With the key unset the door answers every caller 404, as if the route were not there.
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
- The only new setting is `DIGEST_OWNER_EMAIL`. Whoever holds the ops operator key can already
  run ops functions; this adds "mail the owner their test digests", at most five sets an hour.
- Rotating the key is ops's rotation: a new `LANGWATCH_OPS_API_KEY` on the API process and every
  caller, this one included.
