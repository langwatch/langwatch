# ADR-242: An online code engine runs inline code with named variables, and a template's code is inline

**Date:** 2026-12-13

**Status:** Accepted

> One line: while a project has `release_online_evaluations_editor` on, an online evaluation whose
> resolved evaluator version is inline code runs it with the code engine's checks: every variable
> the code names must be supplied, the code stops after 30 seconds in the NLP engine's code
> sandbox, and each returned field must have its type. A template's engine is never workflow code.

## Context

- A code evaluator stores its Python program and the names of the variables it reads on each
  evaluator version (`config.code`, `config.inputs`), and runs as an entry, code and end workflow
  in the NLP engine's code block (`EvaluatorCodeService`). The code block is the one place
  LangWatch runs customer code: a subprocess with its own scratch directory, no inherited
  environment, an egress proxy, and on Cloud a Lambda per project. User code never runs in the
  app or worker process.
- That run is lenient. A variable no mapping supplies reaches the code as empty text, a
  returned `passed` of `"yes"` is read as false and a `score` of `"high"` as 0, and the code may
  hold a worker for the engine's ceiling of 600 seconds. A mistake in the code or the mapping
  becomes a quiet wrong verdict.
- ADR-234 gave every version an engine; inline code is `{ kind: "code", source: "inline" }` and a
  workflow evaluator is `{ kind: "code", source: "workflow" }`. A workflow evaluator's version
  pins only its `workflowId` and runs the workflow's latest version.
- Online evaluations (plan row 2.5) need the code engine to fail a run with an error that names the mistake, and evaluator
  templates (plan row 6.1) need code that a template can pin.

## Decision

1. **Routing.** An online run's monitor reference carries the resolved version's engine. When the
   version stores it as inline code, the run is not a guardrail, and the project has the flag on,
   the evaluation module asks `EvaluatorApi.executeCode` for an engine run (`engineRun: { timeoutMs }`). The
   flag off or unreadable, a guardrail, the evaluate API, a dataset or scenario run, and workflow
   code run as before. So does a version that stores no engine, saved before the flag was on: its
   engine is derived from its legacy fields (`isEngineDerived`), and the checks apply from its
   next save.
2. **Where it runs.** The engine run takes the same path as every code evaluator: the version's
   code, its declared inputs as the variables, the NLP engine's code block. Nothing new executes
   customer code, and no sandbox is weakened or added.
3. **Variables.** The variables are the inputs the code declares. The evaluation supplies them by
   name from its mappings, which a query's variables become (ADR-239). A declared variable the
   run's data has no value for (absent or undefined) fails the run as `CodeVariableMissing`,
   naming each one, before the code starts. Empty text, 0 and null are values: the code runs and
   receives them as text, the way every supplied value reaches it today (null as empty text).
4. **Time limit.** The code node carries `timeout_ms` of 30,000. The engine clamps a request to
   its own ceiling, so the limit can only shorten a run. A stop records `CodeTimeout`.
5. **Failures.** The code block's message leads with the Python class. `SyntaxError`,
   `IndentationError` and `TabError` naming the code's own file (`<code-block>`) record
   `CodeSyntaxError`; any other raise, a `SyntaxError` from text the code parses included, records
   `CodeRaised` with its message and traceback. A failure with no Python class, or of another
   error type such as an unavailable runner, records `CodeEngineFailed`.
6. **Results.** `passed` must be a boolean, `score` a finite number, `label` and `details`
   strings; a null field counts as not returned. A field of another type, or a result with none of
   `passed`, `score` and `label`, records `CodeResultInvalid` naming the field, and no verdict.
   A valid result is recorded with exactly the fields returned.
7. **Templates.** `templateEngineCheckOf` (evaluator contract) refuses workflow code as a
   template's engine and allows every other engine. The template gallery (plan row 6.1) applies it
   when a template file is read and when a template is applied.

## Rationale / Trade-offs

Keeping the code and its inputs in the version's config, not a copy on the engine, keeps one
source a previous release can still edit, as ADR-238 does for the judge's prompt. Checking the
variables in the evaluator module, which owns the code's config, saves the evaluation module a
version read per run.

The checks are only for online runs. The evaluate API, guardrails and dataset evaluations keep
their lenient reading, because their callers may depend on a missing field reading as empty.

30 seconds is long for a check over one trace and short enough that a stuck loop does not hold a
worker for ten minutes. It is a constant, not a setting, until someone needs another value.

## Consequences

- A code evaluator that relied on a missing variable reading as empty, or on `"true"` being read
  as true, fails its online runs once it is saved with the flag on, with an error saying which
  variable or field to fix. An upgrade alone changes no saved code evaluator.
- Workflow evaluators keep running online on their workflow's latest version; they cannot become
  templates.
- A run's `Engine` column already reads `code` for inline code and nothing for a workflow.

## References

- Spec: `modules/evaluation/specs/online-evaluation-code-engine.feature`
- ADR-234 (evaluator engine union), ADR-238 (online LLM judge), ADR-239 (variables from the match
  plan)
