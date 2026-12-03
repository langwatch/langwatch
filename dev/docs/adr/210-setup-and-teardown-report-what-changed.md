# ADR-210: Setup and teardown report what changed

**Date:** 2026-12-01

**Status:** Proposed. The owner is to accept.

## What the owner asked for

On 2026-12-01 the product owner reviewed the shape of setup and teardown results:

> "params => setup => returns data to the judge, right? like teardown also? Seems like it could just be {data} right? we don't need all the fields and everything, I think it's just a bit confusing. I'd probably recommend something like { data: { changes: [....] << kind of like a log, maybe? and same format with teardown? is it a mistake to have these specific fields in the payload like this? This is kind of supplemental to telemetry. Users could put anything they want in there -- but what we want to see is what's changed, really."
>
> "should those actually just use OTel and then return spans with payloads?"
>
> — Product owner, 2026-12-01

## Context

ADR-180 gave connected agents optional setup and teardown hooks, and ADR-194 gave the Scenario Connector the same hooks as code blocks. Both return **state**: a JSON object the platform keeps, passes to teardown and every turn, shows on the run, and puts in the judge's and the simulated user's prompts on every turn.

That one object does three jobs:

1. **Handoff**: the ids teardown needs to clean up (an account id).
2. **Evidence**: what the test changed, which is what the judge and the person reading the run want.
3. **Prompt content**: whatever the author put in it, unfiltered.

The author has no way to say which job a key does. The judge reads handoff ids it cannot use, the reader of the run cannot tell a log from a handle, and teardown's returned object has no agreed shape at all. The platform tells the judge only "Current test state: ..." (`apps/scenario-child/src/services/run-state-roles.service.ts:13-23`).

Nor is the data free-form by accident: the connector's setup check already rejects any key but `state` and `secrets` (`apps/scenario-child/src/rules/connector-block.rules.ts:290-372`), so a block that returns its facts at the top level is told it is wrong.

## Decision

Setup and teardown will **report what changed** as a short list of plain sentences. There is no `data` wrapper: the answer is already the data.

### Contract

| Hook                 | Returns                                  |
| -------------------- | ---------------------------------------- |
| Setup (SDK, ADR-180) | `{ changes?: string[], state?: {...} }`  |
| Connector setup (ADR-194) | `{ changes?, state?, secrets? }`    |
| Call block (ADR-194) | the reply and optional `state`, as today, plus optional `changes` |
| Teardown             | `{ changes?: string[] }`                 |

- **`changes`** is a log of what the hook did: "Created account acct_42 with loyalty tier gold". Entries are plain strings: the judge reads prose, and objects can be accepted later without breaking anyone.
- **`state`** stays handoff data, with the 64 KiB cap. It is no longer shown to the judge or the simulated user.
- Limits on `changes`: 50 lines, 500 characters each, 16 KiB in all. The run (the scenario child) checks them after the answer arrives, in the same order as the Scenario Connector. Over a limit, the hook fails with a message that names the limit. Setup's state is kept, so teardown can still clean up.
- A hook's answer is read as `{ changes?, state? }` only when it is an object with at least one key, every key is `changes` or `state`, `changes` is absent, null or a list, and `state` is absent, null or a plain object. Anything else is old-style state: the whole answer is the state. A connector teardown may also return other keys beside `changes`; they are its returned object.
- A change that is not a string makes the SDK send an error result that still carries the state. A failed hook's state is handed back in the relay's error only for a failed setup, so teardown can still run. It is kept out of logs. The gap for other serialisers is tracked in langwatch/tasks#1326.
- The run record caps call-block changes at 64 KiB in all and flags `callsTooLarge` when it drops turns.

### Who sees what

- **The judge and the simulated user** get one system note in place of "Current test state:":

  ```text
  Parameters: loyaltyTier=gold, refundAmount=49.95
  Setup changed: Created account acct_42 with loyalty tier gold; Added order ord_7
  ```

- **The call block** sees parameters, state, the message and the history.
- **Teardown** is given state and parameters. Its `changes` reach the run page only; the score never sees them, as before (ADR-180).

### Compatibility

Existing agents keep working.

- The connector's setup check accepts `changes` beside `state` and `secrets`.
- In the SDKs, an answer whose only keys are `changes` and `state`, with `changes` a list, is the new shape. Anything else is old-style state, as today (Python `sdks/python/src/langwatch/agent/decorator.py:375-396`; TypeScript `sdks/typescript/src/agent/client.ts:102-119`).
- The result frame gains `changes` beside `state` (`modules/agent/contract/src/connected-agent.protocol.ts:242-243`), additively, so `protocol` stays 1. The platform checks only that `changes` is a list of strings; it enforces no limit.
- `ScenarioHookResult` gains `changes` (`modules/scenario/contract/src/features/execution/scenario-hooks.ts:22-37`).
- When setup returns no `changes`, the judge still sees the state as today, and the run page shows a hint to return `changes`. The fallback is removed in a later major release.

### Telemetry

The owner asked whether this should be OpenTelemetry (OTel) spans with payloads instead. Three options:

- **(a) Return only.** Simple, but nothing lands in the customer's traces.
- **(b) The hook emits OTel spans and the platform reads them back from the trace.** Rejected. Trace ingest is asynchronous, so the judge can run before the spans arrive. Connector blocks run with `do_not_trace` (`apps/scenario-child/src/channels/http/http.connector-block.channel.ts:40-45`), so there would be nothing to read. And it would make every user learn OTel to write a setup.
- **(c) Chosen: return `changes`, and the platform records each as a `scenario.change` span event** (attribute `summary`) on the hook span, which it already opens (`apps/scenario-child/src/services/scenario-run-hooks.service.ts:132`). The judge reads the return value, which is synchronous and needs no tracing. Traces get the same facts for free.

Unverified: that hook spans are exported to the customer's own project. This is checked before the span events are promised in the docs.

### Run page

One view, top to bottom: Parameters; Setup (the `changes` log, with the handoff state collapsed); Conversation (a call block's changes under its turn); Teardown (its changes; on failure, the state it was given and "Test data may be left behind"); Results. The screens are separate UI work, tracked elsewhere.

### Plan

Three PRs, about 1,200 lines with tests:

1. Contract and scenario child: schemas, checks, the system note, span events.
2. SDKs: Python and TypeScript return shapes.
3. UI and docs.

### Open questions, each with its default

- Call blocks may return `changes`: **yes**.
- The simulated user sees `changes`: **yes**.
- The judge sees state for old-style setup: **yes until the next major release**, with a warning.
- Handoff state is shown on the run page: **collapsed, and scrubbed** of secret values.
- Tracing connector blocks, so their calls appear in traces: a **separate follow-up**.

## Rationale / Trade-offs

The owner's own test is "what we want to see is what's changed". A list of sentences is the smallest shape that answers it, and separating it from `state` lets each be checked and shown for its own job. Dropping `data` follows the owner's point that the answer already is the data.

Plain strings lose structure. We accept that: the readers are a judge model and a person, both of whom read prose, and an object form can be added later because the check can accept both. A free-form `state` in the prompt gave the author power but no guidance; a log nudges them to say something useful, at the cost of one more thing to write.

Keeping the old fallback for a release costs a small amount of code and a warning, and avoids breaking every agent that returns state today.

## Consequences

- The judge's and the simulated user's prompts get shorter and more relevant, and handoff ids and bulk data stop reaching the model provider.
- Teardown gains a result shape, so a failed cleanup can be read as a log.
- The result frame, `ScenarioHookResult` and both SDKs change, additively.
- Authors who relied on the judge reading `state` see a warning until they move the facts to `changes`.
- ADR-180's statement that the simulated user and the judge see the current state on every turn is superseded by this one. ADR-194's setup return of `{ state, secrets? }` gains `changes`.

## References

- Related ADRs: ADR-180 (scenario run hooks), ADR-194 (Scenario Connector, on its own branch until merged), ADR-128 (connected agents)
