# ADR-237: Setup and teardown report what changed

**Date:** 2026-12-01, amended 2026-12-11 for teams fully in code

**Status:** Proposed. The owner is to accept.

> One line: setup returns `{ changes, state }` and teardown returns `{ changes }`. `changes` is a
> short list of plain sentences the judge, the simulated user and the run page read; `state` is
> handoff data for the turns and teardown.

> Teams fully in code set up and tear down in pytest or vitest, with factories in their own code
> and the Scenario SDK's per-test list of what they created, deleted in reverse. LangWatch fills
> in no data.

## What the owner asked for

On 2026-12-01 the product owner reviewed the shape of setup and teardown results:

> "params => setup => returns data to the judge, right? like teardown also? Seems like it could
> just be {data} right? we don't need all the fields and everything, I think it's just a bit
> confusing. I'd probably recommend something like { data: { changes: [....] << kind of like a
> log, maybe? and same format with teardown? is it a mistake to have these specific fields in the
> payload like this? This is kind of supplemental to telemetry. Users could put anything they want
> in there -- but what we want to see is what's changed, really."
>
> "should those actually just use OTel and then return spans with payloads?"
>
> Product owner, 2026-12-01

On 2026-12-11 the flow for teams that keep their scenarios fully in code was agreed:

> "No 'world' modes. A test states only the facts it needs. Factories in the customer's own code
> fill the rest (fishery in TS, polyfactory or factory_boy in Python). LangWatch fills nothing,
> which fits fixtures-dropped. Setup and teardown run in their own test process (pytest or
> vitest). Each create goes on a per-test list, and teardown deletes it in reverse, even after a
> failed setup. A run tag catches what the agent made itself. The judge gets a short 'setup
> changed' list, not raw ids."

Its defaults: the Scenario SDK will ship the per-test list helper, about 150 lines per language,
and teardown finds records the agent made by run tag, plus a throwaway tenant where the API has one.
"Teams fully in code" below records it.

## Context

ADR-180 gave connected agents optional setup and teardown hooks, and ADR-194 gave the Scenario
Connector the same hooks as code blocks. Both return **state**: a JSON object the platform keeps,
passes to teardown and every turn, shows on the run, and puts in the judge's and the simulated
user's prompts on every turn.

That one object does three jobs:

1. **Handoff**: the ids teardown needs to clean up (an account id).
2. **Evidence**: what the test changed, which is what the judge and the person reading the run
   want.
3. **Prompt content**: whatever the author put in it, unfiltered.

The author has no way to say which job a key does. The judge reads handoff ids it cannot use, the
reader of the run cannot tell a log from a handle, and teardown's returned object has no agreed
shape at all. The platform tells the judge only "Current test state: ...".

Nor is the data free-form by accident: the connector's setup check rejects any key but `state`
and `secrets` (`apps/scenario-child/src/rules/connector-block.rules.ts`), so a block that returns
its facts at the top level is told it is wrong.

Test data itself is out of scope: [ADR-230](./230-scenario-fixtures-are-dropped.md) dropped
fixtures, so a scenario's test data is ordinary parameters holding JSON, and setup creates the
records from them. This record does not bring fixtures back in any form.

## Decision

Setup and teardown will **report what changed** as a short list of plain sentences. There is no
`data` wrapper: the answer is already the data.

### Contract

| Hook                      | Returns                                                           |
| ------------------------- | ----------------------------------------------------------------- |
| Setup (SDK, ADR-180)      | `{ changes?: string[], state?: {...} }`                           |
| Connector setup (ADR-194) | `{ changes?, state?, secrets? }`                                  |
| Call block (ADR-194)      | the reply and optional `state`, as today, plus optional `changes` |
| Teardown                  | `{ changes?: string[], state?: {...} }`                           |

- **`changes`** is a log of what the hook did: "Created account acct_42 with loyalty tier gold".
  Entries are plain strings: the judge reads prose, and objects can be accepted later without
  breaking anyone.
- **`state`** stays handoff data, with the 64 KiB cap. It is no longer shown to the judge or the
  simulated user.
- Limits on `changes`: 50 lines, 500 characters each, 16 KiB in all, counted in UTF-8 bytes. The
  run (the scenario child) checks them after the answer arrives, with the one check the Scenario
  Connector uses too (`changesSchema`). Over a limit, the hook still succeeds: the run keeps none
  of its changes and flags `changesTooLarge`, and the judge and the simulated user are shown
  neither them nor setup's state. A call block's reply stands, and its turn is recorded as
  `{ turn, changes: [], changesTooLarge: true }`. Only a wrong shape fails a hook: a change that is
  not a string, or a connector setup's `changes` that is not a list of strings. A limit depends on
  the run's data, so it must not fail a cleanup that worked; a wrong shape is the author's bug.
- A hook's answer is read as `{ changes?, state? }` only when it is an object with at least one
  key, every key is `changes` or `state`, `changes` is absent, null or a list, and `state` is
  absent, null or a plain object. Anything else is old-style state: the whole answer is the state.
- Teardown's `state`, or its whole answer when that is old-style, is its returned object, shown on
  the run. A connector teardown may also return other keys beside `changes`; they are its returned
  object. A `state` it returns alone, or beside `changes` only, is unwrapped: what the state holds
  is the returned object.
- A change that is not a string makes the SDK send an error result that still carries the state.
  A failed hook's state is handed back in the relay's error only for a failed setup, so teardown
  can still run, and the run record keeps it on the failed setup, or drops it and flags
  `stateTooLarge` when it is over the 64 KiB cap. A connector setup that fails another check also
  keeps its changes there, within their limits or marked over one; the relay's error carries no
  changes. The state is kept out of logs.
  The gap for other serialisers is tracked in langwatch/tasks#1326.
- The run record caps call-block changes at 64 KiB in all and flags `callsTooLarge` when it drops
  turns.
- The run record also checks each hook's and each call block's `changes` against the same limits
  (`changesSchema`), because `/api/scenario-events` takes them unchecked. Over a limit it keeps
  none of that hook's or that turn's changes and flags `changesTooLarge` on it. Unlike
  `callsTooLarge`, it keeps no part that fits, because a cut list would read as complete.

### Who sees what

- **The judge and the simulated user** get one system note in place of "Current test state:".
  Object and list parameter values print as JSON:

  ```text
  Parameters: loyaltyTier=gold, refundAmount=49.95
  Setup changed: Created account acct_42 with loyalty tier gold; Added order ord_7
  ```

- **A call block's `changes`** reach the run page, under their turn, and the turn's span as
  `scenario.change` events. The judge and the simulated user are not shown them, in the note or in
  the spans the judge reads (`ChangeBlindSpanCollector` filters the events out). They report the
  agent's side effects, which the judge scores from the conversation, not from the test's account.
  A call's place is its position among the agent's replies: the child cannot know the id the
  scenario library gives a reply. A red team attacker may roll a refused turn back, which removes
  its reply and shifts the later ones, so a red team run shows every call's changes after the
  conversation, under the turn they were reported on. A red team run is one whose hooks record
  carries `turnsRollBack: true`, which the child sets on every outcome, errors included; a record
  from before the mark falls back to the run's red team report.
- **The call block** sees parameters, state, the message and the history.
- **Teardown** is given state and parameters. Its `changes` reach the run page only; the score
  never sees them, as before (ADR-180).

### Teams fully in code

A team whose scenarios live in pytest or vitest needs no hooks and no connector:

- **Setup and teardown run in the test process.** pytest's per-test setup and teardown, or
  vitest's `beforeEach` and `afterEach`, create and delete the data.
- **No "world" modes; a test states only the facts it needs.** Factories in the team's own code
  fill the rest, for example fishery in TypeScript, and polyfactory or factory_boy in Python.
  LangWatch fills in no data, as [ADR-230](./230-scenario-fixtures-are-dropped.md) set out when it
  dropped fixtures.
- **A per-test list of created records, deleted in reverse.** The Scenario SDK will ship a helper,
  about 150 lines per language, that records each create on a list the test owns. Teardown deletes
  that list in reverse order. It runs even after a failed setup, so a setup that fails on its third
  create still has its first two deleted.
- **Records the agent itself makes are found by a run tag.** A refund or a ticket the agent creates
  during a turn is not on the list. Setup puts a tag unique to the run in a field the test data
  never sets, and teardown finds and deletes what carries it. Where the API offers a throwaway
  tenant, such as a test organisation or workspace, the test runs in one and teardown deletes it
  whole.
- **The judge gets a short "setup changed" list, not raw ids.** The helper will turn each create
  into a plain sentence. The pytest plugin and vitest runner already report a test's setup and teardown
  in the `SCENARIO_HOOKS_RECORDED` event, whose `hooks` accept `changes`
  (`modules/scenario/contract/src/schemas/event-schemas.ts`), so the run page needs no platform
  change to show them. The judge in code reads what the test hands `scenario.run`, today the state
  with its ids, so the SDK will hand it the list instead.

### Compatibility

Existing agents keep working, with the one exception in the second point.

- The connector's setup check accepts `changes` beside `state` and `secrets`.
- In the SDKs, the new shape is an answer with at least one key, every key `changes` or `state`,
  `changes` absent, null or a list, and `state` absent, null or an object, so `{ state: {...} }`
  alone is the new shape too. An older hook whose answer has only a `state` key is therefore
  unwrapped: its turns and teardown get what that key holds. This is the intended break the
  Rationale accepts. Anything else is old-style state, as today
  (`sdks/python/src/langwatch/agent/`, `sdks/typescript/src/agent/state.ts`).
- The result frame gains `changes` beside `state`
  (`modules/agent/contract/src/connected-agent.protocol.ts`), additively, so `protocol` stays 1.
  The relay checks only that `changes` is a list of strings; the run applies the limits, and the
  run record drops and flags changes over one.
- `ScenarioHookResult` gains `changes`
  (`modules/scenario/contract/src/features/execution/scenario-hooks.ts`).
- When setup returns no `changes`, the judge still sees the state as today, and the run page shows
  a hint to return `changes`. An empty list is changes: setup reported it changed nothing, so the
  judge sees neither, and the run page says "Setup reported no changes." The fallback is removed
  in the next major release.

### Telemetry

The owner asked whether this should be OpenTelemetry (OTel) spans with payloads instead. Three
options:

- **(a) Return only.** Simple, but no trace in the customer's project carries the facts.
- **(b) The hook emits OTel spans and the platform reads them back from the trace.** Rejected.
  Trace ingest is asynchronous, so the judge can run before the spans arrive. Connector blocks run
  with `do_not_trace` (`apps/scenario-child/src/channels/http/http.connector-block.channel.ts`),
  so there would be no spans to read. And it would make every user learn OTel to write a setup.
- **(c) Chosen: return `changes`, and the platform records each as a `scenario.change` span
  event** (attribute `summary`) on the hook span, which it already opens
  (`apps/scenario-child/src/services/scenario-run-hooks.service.ts`), and a call block's on its
  turn's span. The judge reads the return
  value, which is synchronous and needs no tracing. Traces get the same facts for free.

The `scenario.change` span events exist on the hook span. Unverified: that those spans are
exported to the customer's own LangWatch project. This is checked before the docs promise it.

### Run page

One view, top to bottom: Parameters; Setup (the `changes` log, with the handoff state collapsed);
Conversation (a call block's changes under its turn); Teardown (its changes; on failure, the state
it was given and "Test data may be left behind"); Results.

### Delivery

Two PRs:

1. **langwatch**: this decision record and the platform side (the contract and scenario child:
   schemas, checks, the system note, span events; the Python and TypeScript `langwatch` SDK
   return shapes; the run page), plus the hooks page and both agent reference pages.

   The scenarios and connect-agent skills, the in-code and hybrid cookbooks, `test-data.mdx`
   (which will document the run tag, factories and per-test list) and lines 85 and 87 of
   `scenario-connector.mdx` are updated in the follow-up issue
   https://github.com/langwatch/tasks/issues/1432. That work starts after
   https://github.com/langwatch/langwatch/pull/10528 merges, because that PR edits the same files. The in-app cookbook's "State at start" label, now "Handoff state",
   is updated with them.

2. **Scenario SDK**: the per-test list helper, which records each create and deletes in reverse
   even after a failed setup. It also reports the list as setup's and teardown's `changes` and
   hands the judge the "setup changed" list in place of the raw ids.

### Open questions, each with its default

- Call blocks may return `changes`: **yes**.
- The simulated user sees `changes`: **yes**.
- The judge sees state for old-style setup: **yes until the next major release**, with a warning.
- Handoff state is shown on the run page: **collapsed, and scrubbed** of secret values.
- Tracing connector blocks, so their calls appear in traces: a **separate follow-up**.

## Rationale / Trade-offs

The owner's own test is "what we want to see is what's changed". A list of sentences is the
smallest shape that answers it, and separating it from `state` lets each be checked and shown for
its own job. Dropping `data` follows the owner's point that the answer already is the data.

Plain strings lose structure. We accept that: the readers are a judge model and a person, both of
whom read prose, and an object form can be added later because the check can accept both. A
free-form `state` in the prompt gave the author power but no guidance; a log nudges them to say
something useful, at the cost of one more thing to write.

Keeping the old fallback until the next major release costs a small amount of code and a warning,
and avoids breaking every agent that returns state today.

The new shape is told apart by its keys, with no marker. An old-style state whose keys are only
`changes` holding a list, `state` holding an object, or both, is therefore read as the new shape.
We judge that rare and accept it: an explicit marker would change the contract in both SDKs, the
Scenario Connector and the docs, for every author, to protect that one case.

For teams fully in code, keeping factories in their own test code means one place for the
test-data logic, in the language the team already tests in. A per-test list deleted in reverse is
the smallest cleanup that survives a failed setup, small enough for the SDK to ship. The run tag
and the throwaway tenant cover what the list cannot see, at the cost of a tag field the team's API
must accept.

## Consequences

- The judge's and the simulated user's prompts get shorter and more relevant, and handoff ids and
  bulk data stop reaching the model provider.
- Teardown gains a result shape, so a failed cleanup can be read as a log.
- The result frame, `ScenarioHookResult` and both SDKs change, additively.
- Authors who relied on the judge reading `state` see a warning until they move the facts to
  `changes`.
- Teams fully in code write their own factories and, once it ships, use the Scenario SDK's list
  helper for cleanup; LangWatch ships no world modes and fills in no data for them.
- ADR-180's statement that the simulated user and the judge see the current state on every turn is
  superseded by this one. ADR-194's setup return of `{ state, secrets? }` gains `changes`.

## References

- Related ADRs: ADR-128 (connected agents), ADR-180 (scenario run hooks),
  [ADR-194](./194-scenario-agent-connector.md) (Scenario Connector),
  [ADR-230](./230-scenario-fixtures-are-dropped.md) (fixtures dropped).
- Specs: `modules/scenario/specs/scenario-run-hooks.feature`,
  `modules/agent/specs/scenario-hooks-protocol.feature`.
- Docs: `docs/agent-testing/setup-and-teardown-hooks.mdx`,
  `docs/agent-testing/best-practices/test-data.mdx`.
