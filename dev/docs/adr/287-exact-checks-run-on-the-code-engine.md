# ADR-287: Exact checks run on the code engine

**Date:** 2026-12-25

**Status:** Proposed

> One line: the four evaluators that compare text by a fixed rule keep their type and settings, and run as short Python programs in the NLP service's code sandbox. langevals still answers their guardrail calls, and any server whose sandbox cannot run them.

## Context

- langevals is being removed. Four of its evaluators call no model: `langevals/exact_match`, `langevals/basic` (contains and patterns), `langevals/competitor_blocklist` and `langevals/valid_format`.
- Their verdicts depend on Python: its regular expressions, its number parsing, its JSON errors, and the `sqlglot`, `markdown` and `jsonschema` libraries. The same rule written in TypeScript gives other verdicts on real settings, such as a pattern with `(?i)`.
- Code evaluators already run Python in a sandbox, on every install that has an NLP service.

## Decision

1. **A program per evaluator.** `exactCheckProgramOf` in the evaluator contract writes the Python from the stored settings. A setting is written as a JSON string, which is also a Python string, so its text cannot become code.
2. **Same type, same settings, same result.** Nothing stored changes. Every place that runs one of these evaluators uses the program: a saved evaluator, an API call by type, an online evaluation, an experiment, a workflow and a scenario.
3. **Its own run, not a customer's.** The program is ours, so the run gets no run key, no project secret and no trace. The sandbox stops it after 30 s.
4. **Guardrails stay on langevals for now.** A live agent waits for a guardrail, 0.8 s by default through the gateway. Each run starts a Python process. On one CPU a check alone takes 65 to 125 ms, its start included, but eight at once take about 0.7 s each, and a check waits its turn behind other code. On Cloud it can also start a project's Lambda first, which is not measured.
5. **langevals answers where the code engine cannot run the program at all**: no NLP service, code blocks switched off, no Python, a sandbox without the library, or settings the evaluator does not accept. A timeout, a connection error or a failed run does not fall back. It fails by the rules a langevals failure has: an engine that cannot be reached, is starting, has no room for the run or gives it no turn in time is tried again later, and a timeout or a failed run is not. Texts over the engine's size limit skip the evaluation. An exact match with no output or no expected output is refused, as langevals refused it.
6. **Which one ran is only logged**, with the project id and the reason. The texts are not.
7. **Three libraries join the sandbox**, pinned to the versions langevals judged with. Customers' code can import them too, and the docs list them.
8. **`ragas/sql_query_equivalence` is not one of them.** It asks a model whether two queries are equal, so it moves with the RAGAS evaluators. An online evaluation of it skips a trace without its mapped expected contexts, as every evaluator does with a mapped field the trace lacks. v3.37.0 judged it without the table schemas. A verdict on part of the data reads as bad quality, so the skip stays.

## How the verdicts were compared

95 cases: the ones in langevals' own tests, and more at the edges. langevals' answers are recorded in `modules/evaluator/contract/src/__tests__/fixtures/exact-check-verdicts.json`. Status, score, verdict and details are the same in all 95.

- A test in the contract writes each program and runs the ones that need only Python against the record.
- A test in `services/langevals` runs the real evaluators against the record, and the programs that need a library.

Two texts can differ, never a verdict:

- An error from the program leads with Python's class, such as `error: missing )`, where langevals gives the message only.
- When a trace has no input or no output, a failed `langevals/basic` rule quotes `""` where langevals quoted `"None"`.

## Alternatives

- **TypeScript in the app.** Faster, with no process to start. Python's regular expressions, and `sqlglot`, have no equal there.
- **A route in the NLP service, as language detection has.** The checks would be fast enough for a guardrail, but the program would not be the one a person can read and edit once the evaluator becomes a code evaluator.
- **Turn saved evaluators into code evaluators at once.** That needs the code engine to answer a skip and a fast guardrail, and it uses the move that retires the language detector, which is still in review. It is the next step.

## Consequences

- The load of these checks moves from langevals to the NLP service. Each one starts a Python process, about 14 MB each. The service runs 4 at once for each CPU of its limit, at least 2, or the number in `NLPGO_ENGINE_CODE_BLOCK_MAX_CONCURRENT_RUNS`; the rest wait (langwatch/langwatch#11245). With the chart's 1 CPU that is 4 at once. A check from the queue waits behind the runs somebody waits for. A check that gets no turn in 15 s, half of its time, is tried again later. An install with many of these checks gives the service more replicas. On Cloud, a project with one of these checks gets its own Lambda.
- The NLP image grows by the three libraries and their bytecode. The image compiles them once, because the runtime writes no bytecode.
- An app newer than its NLP service finds no `sqlglot`, `markdown` or `jsonschema` in the sandbox, and langevals answers those formats until the service is updated.
- langevals can go for these four once their guardrails run elsewhere and saved ones are code evaluators.

## References

- [`modules/evaluation/specs/exact-checks-on-code-engine.feature`](../../../modules/evaluation/specs/exact-checks-on-code-engine.feature)
- [ADR-242](./242-online-code-engine-runs-inline-code-with-named-variables.md): the code engine
