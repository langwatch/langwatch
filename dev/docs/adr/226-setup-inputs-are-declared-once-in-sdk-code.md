# ADR-226: Setup inputs are declared once, in SDK code

**Date:** 2026-12-07

**Status:** Proposed. Superseded in part by [ADR-230](./230-scenario-fixtures-are-dropped.md): fixture entities, `$ref` links and schema-default filling are dropped.

**Historical note (2026-12-14):** the connector config's fixture fields, `fixturesDatasetId` and `fixtureTypes`, were removed per the [ADR-230 amendment](./230-scenario-fixtures-are-dropped.md). Lines below that describe them as current are marked superseded; the rest of this record is kept as written.

**User flow:**

1. A developer declares setup inputs in SDK code, or points the Connector at that code.
2. A tester opens a scenario, gets a form built from it, and sets only the values that matter.
3. The run page shows what setup filled in and created, and what teardown removed.

## Context

Test data reaches an agent two ways today:

- **Connected agents (ADR-128, ADR-180):** the SDK registers hooks and flat scalar parameters (`modules/agent/contract/src/connected-agent.protocol.ts:74-84`).
- **The Scenario Connector (ADR-194, PR 10248):** pasted setup, call and teardown code, plus a hand-typed `fixtureTypes` schema (`config/connector.ts:177-262`) with its own editor. (Superseded: the `fixtureTypes` field was removed on 2026-12-14.)

That makes two schemas, two editors and three fillers: the SDK, the run (`fillDeclaredFixtures`, `modules/scenario/contract/src/features/run/run-parameters.ts`) and the browser preview (`modules/scenario/browser/src/model/agent-testing/cases/scenario-parameter-draft.ts:11,50`). The product owner's direction: inputs "can/should be defined in code ... and then interpreted by the platform for the UI"; a separate fixtures area and pasted blobs of code are both "probably a mistake"; "connector == sdk".

## Decision

We will have one contract.

1. **The SDK owns the inputs:** `setup`, `call`, `teardown` and **one input schema** in code (zod or pydantic). Factories fill defaults; entities link with `{"$ref": "users[0]"}` values.
2. **The SDK sends it on register**, as JSON Schema plus a hash. The platform stores it per agent and never edits it.
3. **Validating is split from filling.** The server validates saved values on save and at run start (ajv works there, not under the browser's CSP). A `$ref` value skips type checks until setup resolves it. **Only the SDK fills.** Until a connector is migrated (slice 6), the platform fill stays for it.
4. **One form.** Scenario parameters and fixtures merge into one "Setup inputs" form. Plain `default`s show read-only. Factory fields are marked "set by setup".
5. **Scenarios aren't tied to one agent** (`run-parameters.ts:225-230`). A save validates against each agent the scenario targets. A run validates against the agent it runs on.
6. **Scenario-only parameters** (names no agent declares, such as inline `{ key: value }`) stay as today: they feed the situation text, unchecked.
7. **Refusal.** Saved values that fail the live schema refuse the run before setup; the run page names the fields and offers "Re-save inputs". The hash is only a per-(scenario, agent) "schema changed" hint.
8. **Show everything.** The run page shows the filled input, state and teardown result, and a hosted run links to its code version. Offline, the form reads "schema from <time>".
9. **The Connector is the same SDK code, hosted by LangWatch**, for teams without a server: no pasted code, no second schema.
10. **Migration.** Existing connectors' `fixtureTypes` stay readable as a derived schema. (Superseded: the field was removed on 2026-12-14; a stored config that carries it still loads and drops the key on its next save.) Once hosting ships, the fixture-types editor goes, and pasted setup/teardown is frozen: it still runs and carries a "legacy, read-only" badge.

The schema also drives the run dialog, run drawer, public API (values in, filled input out) and generated docs.

## Data shape

```jsonc
// register.agents[i], added fields
"inputSchema": { "type": "object", "properties": { ... }, "$defs": { ... } },
"inputSchemaHash": "sha256:…"

// scenario, saved
"setupInputs": { "values": { "users": [{ "tier": "gold" }] },
                 "seenSchema": { "<agentId>": "sha256:…" } }   // hint only

// setup result frame, added field
"input": { "users": [{ "id": "u_1", "tier": "gold", "email": "…" }] }
```

The hook record gains `input`; state stays capped by `STATE_MAX_BYTES` (`connected-agent.constants.ts:20`).

## Call sequence

1. The SDK (self-run or hosted) registers `inputSchema` and hash; the platform builds the form.
2. On save, the server validates against each target agent's schema.
3. At run start it validates against the live schema, or refuses as `setup_inputs_invalid`, naming the fields.
4. `call kind=setup` sends raw values. The SDK fills, resolves links, runs setup and returns `{ input, state }`.
5. Turns run, then teardown runs with the state.

## Keep, change, remove

**Keep:** the frames, hook kinds, statuses and recording (`modules/scenario/contract/src/features/execution/scenario-hooks.ts`).

**Change:**

- `connected-agent.protocol.ts:74-84`, `config/connected.ts`: add `inputSchema` and hash.
- `modules/agent/process/src/rules/connected-agent-parameter-spec.rules.ts`: keep the schema, don't flatten to scalars.
- `run-parameters.ts`: validate, don't fill.
- `modules/scenario/browser/src/ui/sections/agent-testing/cases/scenario-parameters-editor.tsx`: becomes the Setup inputs form.
- `sdks/python/src/langwatch/agent/{decorator,schema}.py`, `sdks/typescript/src/agent/{define,schema}.ts`: input model, hash, fill, return `input`.
- `apps/scenario-child/src/services/scenario-connector.service.ts`: runs hosted SDK code.

**Remove** (once nothing stored needs them):

- `connector-fixture-types-editor.tsx`, `model/fixture-type-rows.ts`, `fixtureTypes` editing in `connector-form.ts`;
- `fillFixture`, `fillDeclaredFixtures`, `assertFixtureReferencesResolve`, `assertScenarioFixturesFitDeclaredTypes`;
- the preview fill in `scenario-parameter-draft.ts`. (`readConnectorFixtureTypes` stays for migration. Superseded: the fixture fields were removed on 2026-12-14.)

## Slices (one PR each, nothing frozen before its replacement ships)

1. Protocol and storage.
2. Python and TypeScript SDKs.
3. Server: validate on save and at run start, record `input`. Send raw values only to agents that declare an input schema in SDK code; legacy connectors keep the platform fill until migrated (slice 6).
4. UI: Setup inputs form, "Re-save inputs", run page, drawer, API, docs.
5. Hosted SDK code for the Connector.
6. Connector migration: remove the editor, freeze pasted setup/teardown with the badge.
7. Delete the platform and browser fillers, once every connector is migrated (slice 6).

## Risks

- **Availability.** Factory values show only after a run.
- **Drift.** A schema change can break saved scenarios (see refusal, above).
- **Hosted code security.** Installing or importing code runs it: sandbox it (as ADR-033), fence egress (ADR-195), pin versions, vault-only secrets.
- **Inbound calls.** Hosted setup reaches customer systems: they allow LangWatch's egress addresses and store credentials with us.
- **Schema blow-up.** pydantic and zod emit schema-level `$defs`/`$ref` (not value links). Inlining multiplies shared entities and never ends on recursive ones, so the platform never inlines. Register refuses recursion through JSON Pointer refs (`#` or `#/...`); plain-name anchors (`$anchor` with `$ref: "#name"`) are not resolved or followed. pydantic and zod emit `#/$defs/...` pointers, not anchors. Register also refuses schemas over 64 KiB, or nested more than 64 levels deep (the root is level 1; a schema field costs about 2 levels), with `parameters_invalid`.

## Open questions

1. **How does the Connector host SDK code?** This is the owner's decision. The reviewers disagree:
   - **Package or git ref:** no pasted blobs, real versions and dependencies. Cost: registry or repo access, plus install-time code to sandbox.
   - **One uploaded SDK module, in the existing sandboxed runner:** the simplest secure v1. Cost: risks bringing back pasted blobs; no dependencies.
2. How is a secret field marked?
3. Is the pasted call block frozen too?
4. Does the Go SDK join?
5. When are legacy `fixtureTypes` deleted? (Answered: removed on 2026-12-14, per the ADR-230 amendment.)

## References

- ADR-128, ADR-180, ADR-194 (open in PR 9236), ADR-210 "setup and teardown report what changed" (open in PR 10193)
- Specs: `modules/agent/specs/scenario-{hooks-protocol,connector-agent}.feature`
