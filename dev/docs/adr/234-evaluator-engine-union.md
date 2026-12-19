# ADR-234: An evaluator version names its engine; evaluatorType is the derived alias

**Date:** 2026-12-12

**Status:** Accepted

**Amended by:** [ADR-247](./247-online-deterministic-engine.md), which gives `query` its fields, its
mapping from `langwatch/query` and its alias (decisions 1, 3, 4 and 5 below). The `pii` amendment
(2026-12-19, below) adds the PII engine.

> One line: every evaluator version carries an **engine**, a union on `kind` (`llm_judge`, `decision`,
> `agent`, `code`, `query`, `specialised`), stored in a new nullable `engine` column on `Evaluator` and
> snapshotted on `EvaluatorVersion`. The legacy `config.evaluatorType` stays the public alias REST, the SDKs
> and MCP read, and each is derived from the other.

## Context

- How an evaluator judges was implied by two strings: `Monitor.checkType` and `Evaluator.config.evaluatorType`.
  Online evaluations (phase 1.2 of the online evaluations plan) need engines that carry their own settings
  (a judge's result type and failing answers, a decision model's questions, an agent's tools) and that a
  version snapshots, so a label moved to another version runs that version's engine.
- Execution already reads the evaluator type from the resolved version (langwatch/langwatch#10096).
- The previous release must keep reading what this one writes, through a rolling deploy and after a rollback.
  Two readers in it make a new key inside `config` unsafe:
  - a built-in evaluator with empty `settings` recovers every top-level config key except `evaluatorType` and
    `settings` as a setting (`resolveEvaluatorEffectiveSettings`), so `config.engine` would reach the judge;
  - `codeEvaluatorConfigSchema` is `.strict()`, so a code evaluator with `config.engine` fails to parse.
- REST, the SDKs and MCP publish `config` as stored. A key added there changes their output.

## Decision

1. **The union** lives in the evaluator contract (`evaluator-engine.ts`). Unknown keys are dropped, not
   refused, so an older reader parses what a newer writer adds; an unknown `kind` parses as no engine.

   | Kind          | Fields today                             | Later slices add                            |
   | ------------- | ---------------------------------------- | ------------------------------------------- |
   | `llm_judge`   | `resultType`: pass_fail, score, category | prompt, model, categories, failOn, examples |
   | `decision`    | `resultType`                             | questions, verdict question, reason codes   |
   | `agent`       | `resultType`                             | instructions, model, tools, maxSteps        |
   | `code`        | `source`: inline, workflow               | language, code, variables (inline only)     |
   | `query`       | `resultType`, `column`, `failOnMatch`    | (ADR-247)                                   |
   | `pii`         | none; its settings stay in `config`      | (ADR-213: runs on the LangWatch PII model)  |
   | `specialised` | `evaluatorType`                          | kind (pii, topics, ...) and settings        |

2. **Storage** is a nullable JSONB `engine` column on `Evaluator` and on `EvaluatorVersion` (one additive
   migration). A version snapshots the row's engine when it is appended. `config` is unchanged.
3. **Mapping from today's evaluators** (`deriveEvaluatorEngine`):

   | Evaluator today                                                                                  | Engine                                      |
   | ------------------------------------------------------------------------------------------------ | ------------------------------------------- |
   | `langevals/llm_boolean`, `llm_score`, `llm_category`                                             | `llm_judge` with pass_fail, score, category |
   | the same, with a decision model as `settings.model`                                              | `decision` with the same result type        |
   | any other catalogue type (`langevals/*`, `ragas/*`, `presidio/*`, `azure/*`, `openai/*`, native) | `specialised` naming the type               |
   | `type: "code"`                                                                                   | `code`, source inline                       |
   | `type: "workflow"`                                                                               | `code`, source workflow                     |
   | `langwatch/query`, its fields read from `settings` (ADR-247)                                     | `query`                                     |
   | `presidio/pii_detection`                                                                         | `pii`                                       |
   | a type the catalogue does not hold, or none                                                      | no engine (`unknown_evaluator_type`)        |

4. **The alias back** (`evaluatorTypeAliasOfEngine`): `llm_judge` and `decision` read as the `langevals/llm_*`
   type of their result type, `specialised` as the type it names, inline code as `code/<evaluator id>`,
   workflow code as `custom/<workflow id>`, `query` as `langwatch/query` (ADR-247), `pii` as
   `presidio/pii_detection`. `agent` has no alias yet.
5. **Reading** (`readEvaluatorEngine`): while a previous release can write the legacy fields without the
   engine, the legacy fields win. A stored engine they no longer map onto is stale and the derived one is
   read; a version with no stored engine reads the derived one; a stored engine with no legacy type to
   compare with (agent) is read as stored. `query` is derived from `config.evaluatorType` like the
   others (ADR-247).
6. **Execution** reads the evaluator type from the resolved version (`evaluatorTypeAliasOfVersion`): the legacy
   name, else the engine's alias, else `Monitor.checkType`. The run's `Engine` result column records the
   resolved version's engine kind (workflow code records none, as before), so a judge on a decision model
   now records `decision`. A judge's kind follows the model in the settings the run hands it (nested
   settings, recovered top-level keys or the monitor's parameters), as execution dispatches on that model.
7. **Writes** record the engine while the project has `release_online_evaluations_editor` on. Off, or
   when the flag cannot be read, a save records none and readers derive it. A save whose legacy type is
   unknown clears a stored engine, so a stale one is never read back for a type it no longer names.
   A copy, push or sync is the one exception: it writes the source's engine whenever that engine
   holds failing answers, questions or reasons, flag on or off, so a copy is never less than its
   source (ADR-240 decision 7).
8. **The public wire is unchanged.** The REST evaluator response and version list leave `engine` out;
   `checkType` stays a denormalised copy on the monitor.

## Amendment: the PII engine (2026-12-19)

PII detection gets an engine of its own so the online evaluation editor can write it, as it writes
`query`. It holds no fields: the kinds to find and the threshold stay in `config.settings`, where every
release reads them.

- The previous release parses `{ kind: "pii" }` as no engine (rule 1) and derives `specialised`
  naming `presidio/pii_detection` from the config (rule 5), so it still runs the evaluator. A save
  therefore always keeps `config.evaluatorType`; an engine without it would read as no alias there.
- The evaluation event's `engine` field is a closed list in the previous release, so a PII run
  records `specialised` in the result column, as every PII run did before. The engine kinds and the
  recorded values are separate lists in the evaluation contract.
- Tests against frozen copies of the previous release's engine files prove both
  (`modules/evaluator/contract/src/__tests__/previous-release/`).

## Consequences

- No backfill: every reader derives the engine of a row written before this release.
- Once no supported release writes the legacy fields without the engine, rule 5 can trust the stored engine,
  and the slices that add engine settings (plan rows 2.3 to 2.5) store them in this column.
- The LangWatchQL `evaluators` table omits the column until the engine is published; the run's engine is
  already on the `evaluations` view as `Engine`.

## References

- Spec: `modules/evaluator/specs/evaluator-engine.feature`,
  `modules/evaluation/specs/evaluator-version-on-run.feature`
- ADR-231 (the evaluation result shape), langwatch/langwatch#9124 (versions and labels),
  langwatch/langwatch#10491 (the `Engine` result column)
