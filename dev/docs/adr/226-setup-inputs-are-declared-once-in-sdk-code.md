# ADR-226: Setup inputs are declared once, in SDK code

**Date:** 2026-12-07

**Status:** Proposed

## Context

Test data reaches an agent two ways today:

- **Connected agents (ADR-128, ADR-180).** The SDK registers hooks and a flat schema of scalar parameters (`modules/agent/contract/src/connected-agent.protocol.ts:74-84`, `config/connected.ts:8-20`).
- **The Scenario Connector (ADR-194, PR 10248).** Setup, call and teardown code is pasted into LangWatch, with a hand-typed `fixtureTypes` schema (`config/connector.ts:177-262`) and its own editor. The platform fills defaults (`fillDeclaredFixtures`, `modules/scenario/contract/src/features/run/run-parameters.ts`).

Two schemas, two editors, two fillers. The product owner's direction: inputs "can/should be defined in code ... and then interpreted by the platform for the UI", the separate fixtures area "is probably a mistake", pasting big blobs of code is "probably also a mistake", and "connector == sdk ... the same features/experience, but just wrap it in a connector".

## Decision

We will have one contract.

1. **The SDK owns the inputs.** An agent declares `setup`, `call`, `teardown` and **one input schema** in code (zod or pydantic). Defaults are the factories. Entities link to each other with `{"$ref": "users[0]"}` values.
2. **The SDK sends it on register**, as JSON Schema plus a hash.
3. **The platform derives one `inputSchema` per agent and never edits it.**
4. **One form.** Scenario parameters and fixtures merge into one "Setup inputs" form, built from the schema.
5. **One filler.** Only the SDK fills defaults and resolves links. Setup returns the filled input.
6. **The run records** the filled input, the state and the teardown result.
7. **Drift refuses.** If the live schema hash differs from the hash the scenario's inputs were saved against, the run is refused before setup.
8. **The Connector is the same SDK code, hosted by LangWatch**, for teams without a server: a package or repo reference, not pasted code or a second schema.
9. **Migration.** Existing connectors' `fixtureTypes` stay readable. The fixture-types editor is removed. Pasted setup/teardown is frozen: it runs, but can't be edited or added.

## Data shape

```jsonc
// register.agents[i], added fields
"inputSchema": { "type": "object", "properties": { ... }, "$defs": { ... } },
"inputSchemaHash": "sha256:…"   // over canonical JSON of inputSchema

// scenario, saved
"setupInputs": { "values": { "users": [{ "tier": "gold" }] }, "schemaHash": "sha256:…" }

// setup result frame, added field
"input": { "users": [{ "id": "u_1", "tier": "gold", "email": "…" }] }
```

The run's hook record (`modules/scenario/contract/src/features/execution/scenario-hooks.ts`) gains `input` next to `state`.

## Call sequence

1. The SDK (self-run or hosted) starts and sends `register` with `inputSchema` and its hash.
2. The platform stores both and builds the Setup inputs form from them.
3. The scenario saves only the values its author set, plus the hash.
4. At run start a hash mismatch fails as `input_schema_changed`; setup never runs.
5. `call kind=setup` sends the raw values. The SDK validates, fills defaults, resolves links, runs setup and returns `{ input, state }`.
6. Turns run, then teardown runs with the state.

## Keep, change, remove

**Keep:** the register/call/result frames and hook kinds; hook statuses, the 64 KiB state cap and recording (`scenario-hooks.ts`).

**Change:**
- `connected-agent.protocol.ts:74-84`: add optional `inputSchema`, `inputSchemaHash`.
- `config/connected.ts`: store them.
- `modules/agent/process/src/rules/connected-agent-parameter-spec.rules.ts`: derive `inputSchema` instead of flattening to scalars.
- `run-parameters.ts`: stop filling; pass raw values through.
- `modules/scenario/browser/src/ui/sections/agent-testing/cases/scenario-parameters-editor.tsx`: becomes the Setup inputs form.
- `sdks/python/src/langwatch/agent/{decorator,schema}.py`, `sdks/typescript/src/agent/{define,schema}.ts`: input model, hash, fill, return `input`.
- `apps/scenario-child/src/services/scenario-connector.service.ts`: runs hosted SDK code.

**Remove:**
- `connector-editor/ui/blocks/connector-fixture-types-editor.tsx` and `model/fixture-type-rows.ts`.
- `fixtureTypes` editing in `connector-form.ts`.
- Once no stored connector needs them: `fillFixture`, `fillDeclaredFixtures`, `assertFixtureReferencesResolve`, `assertScenarioFixturesFitDeclaredTypes`.
- `readConnectorFixtureTypes` stays for migration.

## Slices (one PR each)

1. Protocol and storage: `inputSchema` and hash on register, with a spec.
2. Python and TypeScript SDKs.
3. Platform: send raw values, record `input`, refuse on hash drift.
4. UI: one Setup inputs form in the scenario editor and the run dialog.
5. Connector migration: legacy `fixtureTypes` shown as a derived schema, editor removed, pasted setup/teardown frozen.
6. Hosted SDK code for the Connector, once open question 1 is settled.
7. Delete the platform filler.

## Risks

- **Availability.** Filling needs a live SDK, so the form shows static defaults; factory output appears after the run.
- **Drift.** In a rolling deploy, instances disagree on the hash and runs refuse until they agree. The error names both.
- **Hosted code security.** Installing and importing a package runs its code. It needs a sandbox (as ADR-033), the egress fence (ADR-195), pinned versions and vault-only secrets.
- **Inbound calls.** Hosted setup reaches the customer's database or API, so the customer allows LangWatch's egress addresses and stores credentials with LangWatch.
- **Schema blow-up.** pydantic and zod emit schema-level `$defs`/`$ref` (not the value links above). Inlining multiplies a shared entity's size; a recursive one never ends. The platform keeps `$defs` and never inlines. Register refuses recursive refs and schemas over 64 KiB with `parameters_invalid`.

## Open questions

1. **How does the Connector host SDK code?** npm or pip package (versioned, needs registry auth), git ref (pinned commit, needs repo access) or one uploaded module (simplest, no dependencies)?
2. Should a hash change pass when the saved values still validate?
3. How does the schema mark a secret field?
4. Is the pasted call block frozen too?
5. Does the Go SDK (`sdks/go`) join in the same slice?
6. When are legacy `fixtureTypes` deleted?

## References

- ADR-128, ADR-180, ADR-194 (open in PR 9236), ADR-210 "setup and teardown report what changed" (open in PR 10193)
- Specs: `modules/agent/specs/scenario-hooks-protocol.feature`, `modules/agent/specs/scenario-connector-agent.feature`
