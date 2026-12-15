# ADR-230: Scenario fixtures are dropped; an object or list is an ordinary parameter value

**Date:** 2026-12-10

**Status:** Accepted. Supersedes the fixture parts of [ADR-194](./194-scenario-agent-connector.md)
(fixture types on the Scenario Connector) and [ADR-226](./226-setup-inputs-are-declared-once-in-sdk-code.md)
(fixture entities, `$ref` links and schema-default filling in the input schema).

**Amended 2026-12-14:** the connector config's `fixturesDatasetId` and `fixtureTypes` fields are
removed, not kept (decision 5). A stored config that carries them still loads, and the keys are
dropped on its next save.

> One line: a run parameter holds a scalar or any JSON object or list. LangWatch passes the value
> on as it is, to the scenario text, to a Scenario Connector's blocks and to a connected agent's
> `params`. There are no fixtures, no fixture types, no `$ref` links and no schema defaults.

## Context

- ADR-194 gave the Scenario Connector **fixture types**: JSON Schemas whose `default`s filled the
  fields a scenario left out. ADR-226 kept them as `$defs` entities in one input schema, with
  explicit `{"$ref": "customers[0].id"}` links between entities that the run checked and setup
  resolved.
- Built, that meant a second schema and editor on the connector, a **+ Fixture** button, fixture
  cards and default chips in the scenario editor, a platform filler (`fillFixture`), a link checker,
  two error codes (`scenario_parameter_fixture_invalid`, `scenario_parameter_fixture_schema_invalid`)
  and a second channel to connected agents (`run.fixtures`) beside `params`.
- The product owner decided, more than once, that fixtures are dropped (decision record
  `dec.langwatch.2026-12-10-drop-scenario-fixtures`), and that the removal ships as one change.
  What a fixture held, test data as JSON, stays useful; the concept around it does not.

## Decision

1. **A value is a scalar or JSON.** A run parameter value is a string, number or boolean, or any
   JSON object or list. The caps stay: 32 levels of objects and lists per value, the value itself
   counted as one, and 64 KiB for a run's values together, the scenario's defaults included.
   A field inside a value cannot be named `__proto__`, `constructor` or `prototype`.
2. **LangWatch passes it on unchanged.** No `$ref` is read or checked, no schema default is filled,
   and the order of values carries no meaning beyond declaration order.
3. **One channel to agents.** A connected agent receives every value, object and list values
   included, in `params`. `run.fixtures` is removed from the relay envelope and from both SDKs.
   A registered parameter whose schema is an object, an array or a bare `$ref` (a pydantic or zod
   model) is an untyped parameter that takes any JSON.
4. **The editor types JSON into a plain row.** In a row with no type, text that starts with `{` or
   `[` is parsed as JSON and saved as an object or list; text that does not parse shows "Not valid
   JSON" and blocks the save; quoted text saves as a string. A row typed `string` keeps text. The
   run drawer labels such a value "JSON".
5. **No fixture types.** The connector editor has no fixture types section, and the agent APIs
   return no `fixtureTypes`. The connector config's `fixturesDatasetId` and `fixtureTypes` fields
   are removed. A stored config that carries them still loads, because the config schema ignores
   keys it does not name, and the keys are dropped on its next save.
6. **No migration.** Saved object and list values already fit the new shape, so they load and save
   unchanged.

## Rationale / Trade-offs

Keeping JSON values while dropping the machinery around them leaves stored data with nothing to
migrate: saved values load and save as they are. It does not keep every run working unchanged.
Setup that relied on the platform filling schema defaults into a value must now supply them
itself, and a run that supplies a value for a name only a connector's `fixtureTypes` declared is
refused as unknown until the scenario declares that name. What is given up is the
platform's own help: a scenario's test data is no longer checked against a schema, and a missing
field is no longer filled from a default. Setup code, which already had to create the records and
learn their real ids, now also applies its own defaults and links. That is one place for the logic
instead of three (the SDK, the run and the browser preview), which is what ADR-226 set out to reach.

Removing `run.fixtures` outright rather than keeping a deprecated copy means a hook written
against it receives none on the new platform; such a hook reads the same values from `params`
instead. `run.fixtures` shipped in TypeScript SDK 2.6.0 and Python SDK 2.1.0, and the TypeScript
SDK up to 3.1.0 also drops object values from `params`. So a hook on those releases gets no test
data until it moves to the SDK release after TypeScript 3.1.0 or Python 2.2.0, which reads object
values from `params`. This is a breaking change for the SDKs and the agent REST responses, and it
is released as one. The feature had days of use, so no compatibility copy is kept.

## Consequences

- Removed: `fillFixture`, `fillDeclaredFixtures`, `assertScenarioFixturesFitDeclaredTypes`, the
  `$ref` checker, the fixture schema types, the fixture types editor, **+ Fixture**, fixture cards
  and default chips, the two fixture error codes, and `run.fixtures`.
- The run refuses only what any value is refused for: a name nothing declares, a value outside its
  options, a missing required value, past the depth or byte cap.
- ADR-226's later slices (an SDK-owned input schema, server-side validation, one setup-inputs form)
  remain open, without entities, links or platform filling.
- Docs teach test data as ordinary parameters holding JSON, read from `params` and
  `input["params"]`.

## References

- Related ADRs: [ADR-194](./194-scenario-agent-connector.md),
  [ADR-226](./226-setup-inputs-are-declared-once-in-sdk-code.md), ADR-128 (connected agents),
  ADR-180 (scenario hooks).
- Specs: `modules/scenario/specs/scenario-run-hooks.feature`,
  `specs/scenarios/scenario-run-parameters.feature`,
  `modules/agent/specs/scenario-connector-agent.feature`.
- Decision record: `dec.langwatch.2026-12-10-drop-scenario-fixtures`.
