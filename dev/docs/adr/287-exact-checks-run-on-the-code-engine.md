# ADR-287: Exact checks run on the code engine

**Date:** 2026-12-25

**Status:** Proposed

> One line: the seven evaluators that compare text by a fixed rule keep their type and settings, and run as short Python programs in the NLP service's code sandbox, guardrails included. langevals still answers a guardrail on a streamed chunk, and any server whose sandbox cannot run them.

## Context

- langevals is being removed. Seven of its evaluators call no model: `langevals/exact_match`, `langevals/basic` (contains and patterns), `langevals/competitor_blocklist`, `langevals/valid_format`, and the context checks `ragas/context_precision`, `ragas/context_recall` and `ragas/context_f1`.
- Their verdicts depend on Python: its regular expressions, its number parsing, its JSON errors, and the `sqlglot`, `markdown` and `jsonschema` libraries. The same rule written in TypeScript gives other verdicts on real settings, such as a pattern with `(?i)`.
- Code evaluators already run Python in a sandbox, on every install that has an NLP service.

## Decision

1. **A program per evaluator.** `exactCheckProgramOf` in the evaluator contract writes the Python from the stored settings. A setting is written as a JSON string, which is also a Python string, so its text cannot become code.
2. **Same type, same settings, same result.** Nothing stored changes. Every place that runs one of these evaluators uses the program: a saved evaluator, an API call by type, an online evaluation, an experiment, a workflow and a scenario.
3. **Its own run, not a customer's.** The program is ours, so the run gets no run key, no project secret and no trace. The sandbox stops it after 30 s.
4. **Guardrails run as code too, except on a streamed chunk.** The gateway gives a guardrail 12 s on a request or a response, and an API call gives it 28 s. The sandbox stops a guardrail's check after 10 s, so its own answer comes first. A sandbox that has no room, cannot be reached, times out or fails gives no verdict, and langevals is not asked: the gateway follows the guardrail's failure mode, and an API call answers by [ADR-282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md). The gateway waits only 50 ms for a streamed chunk. One check alone takes 63 ms, so every chunk would go through unread, and langevals keeps answering those.
5. **A guardrail runs on the shared NLP service, not on the project's function.** On Cloud each project has its own function. It is created on first use, updated on the first run after a deploy that changes its image or settings, and deleted after 7 idle days, and the first run waits up to 30 s for each. A guardrail cannot wait that long, and it needs no function of its own, because the program is ours. `executeFixedProgramSync` in the workflow module runs it on the one shared service, the same that detects languages ([ADR-281](./281-language-detection-runs-in-nlpgo.md)). It refuses an event that carries a project key or secret, as every run of customer code does. When the shared service cannot be reached, answers with a failure or has no room, the project's own function gets the run. Where one NLP service serves every project, nothing changes. Online evaluations and experiments stay on the project's function, so their load never delays a guardrail.
6. **langevals answers where the code engine cannot run the program at all**: no NLP service, code blocks switched off, no Python, a sandbox without the library, or settings the evaluator does not accept. A timeout, a connection error or a failed run does not fall back. It fails by the rules a langevals failure has: an engine that cannot be reached, is starting or has no room for the run is tried again later, and a timeout or a failed run is not. Texts over the engine's size limit skip the evaluation. An exact match with no output or no expected output is refused, as langevals refused it.
7. **Which one ran is only logged**, with the project id and the reason. The texts are not.
8. **Three libraries join the sandbox**, pinned to the versions langevals judged with. Customers' code can import them too, and the docs list them.
9. **The context checks need no library.** langevals measures how close two contexts are with `rapidfuzz`. Each program holds the one distance its settings name, in plain Python, and gives the same number. Two texts of 10,000 characters take under 0.1 s. The contexts reach the program as the list of texts langevals is sent.
10. **`ragas/sql_query_equivalence` is not one of them.** It asks a model whether two queries are equal, so it moves with the RAGAS evaluators. An online evaluation of it skips a trace without its mapped expected contexts, as every evaluator does with a mapped field the trace lacks. v3.37.0 judged it without the table schemas. A verdict on part of the data reads as bad quality, so the skip stays.

## How the verdicts were compared

224 cases: the ones in langevals' own tests, and more at the edges. langevals' answers are recorded in `exact-check-verdicts.json` (95) and `context-check-verdicts.json` (129), in `modules/evaluator/contract/src/__tests__/fixtures/`. Status, score, verdict and details are the same in all of them.

- A test in the contract writes each program and runs the ones that need only Python against the record.
- A test in `services/langevals` runs the real evaluators against the record, and the programs that need a library.

Two texts can differ, never a verdict:

- An error from the program leads with Python's class, such as `error: missing )`, where langevals gives the message only.
- When a trace has no input or no output, a failed `langevals/basic` rule quotes `""` where langevals quoted `"None"`.

## How long a check takes

Measured on the built NLP service held to 1 CPU and 1 GiB, over HTTP, each check with its Python process started:

| Checks at once | `langevals/basic`, middle and 95% | `langevals/valid_format` for SQL, middle and 95% |
| --- | --- | --- |
| 1 | 63 ms, 74 ms | 123 ms, 142 ms |
| 8 | 713 ms, 811 ms | 1.3 s, 1.5 s |
| 16 | 1.5 s, 2.0 s | 2.8 s, 3.7 s |
| 32 | 3.0 s, 5.0 s | 5.5 s, 9.0 s |

So a busy service adds seconds to a guarded call, and at 32 at once a slow check comes near the 10 s limit. The start of a project's function on Cloud is not in these numbers.

## Alternatives

- **TypeScript in the app.** Faster, with no process to start. Python's regular expressions, and `sqlglot`, have no equal there.
- **A route in the NLP service, as language detection has.** The checks would be fast enough for a streamed chunk, but the program would not be the one a person can read and edit once the evaluator becomes a code evaluator.
- **Turn saved evaluators into code evaluators at once.** That needs the code engine to answer a skip and a guardrail on a streamed chunk, and it uses the move that retires the language detector, which is still in review. It is the next step.

## Consequences

- The load of these checks moves from langevals to the NLP service. Each one starts a Python process, and nothing limits how many run at once until langwatch/langwatch#11245 lands. Fifty at once take about 0.7 GB of memory and 3.5 s of CPU, where the chart gives the service 1 replica, 1 CPU and 1 GiB. An install with many of these checks gives it more replicas. On Cloud, a project with one of these checks gets its own Lambda.
- The NLP image grows by the three libraries and their bytecode. The image compiles them once, because the runtime writes no bytecode.
- An app newer than its NLP service finds no `sqlglot`, `markdown` or `jsonschema` in the sandbox, and langevals answers those formats until the service is updated.
- On Cloud the first online evaluation after a project's function is created or updated waits until AWS has it ready, up to 30 s. A guardrail waits for that only when the shared service did not take its run, and follows its failure mode when time runs out.
- The shared service gets the load of every guarded project's checks. It runs one replica on Cloud today, so its size needs a look before many projects guard with these checks.
- langevals can go for these seven once guardrails on streamed chunks have another answer and saved ones are code evaluators.

## References

- [`modules/evaluation/specs/exact-checks-on-code-engine.feature`](../../../modules/evaluation/specs/exact-checks-on-code-engine.feature)
- [ADR-242](./242-online-code-engine-runs-inline-code-with-named-variables.md): the code engine
