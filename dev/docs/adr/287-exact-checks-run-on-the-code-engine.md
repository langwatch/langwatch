# ADR-287: Exact checks run on the code engine

**Date:** 2026-12-25

**Status:** Proposed. Amended by [ADR-292](./292-no-evaluator-falls-back-to-langevals.md): langevals answers none of these checks, and our process answers the competitor blocklist too.

> One line: the seven evaluators that compare text by a fixed rule keep their type and settings, and each is a short Python program. Our own process answers exact match, plain basic rules and the context checks with the program's verdict, and the NLP service's code sandbox runs the others, guardrails included. langevals still answers a guardrail on a streamed chunk that needs the sandbox, and any server whose sandbox cannot run the program.

## Context

- langevals is being removed. Seven of its evaluators call no model: `langevals/exact_match`, `langevals/basic` (contains and patterns), `langevals/competitor_blocklist`, `langevals/valid_format`, and the context checks `ragas/context_precision`, `ragas/context_recall` and `ragas/context_f1`.
- Their verdicts depend on Python: its regular expressions, its number parsing, its JSON errors, and the `sqlglot`, `markdown` and `jsonschema` libraries. A pattern written for Python gives other verdicts in TypeScript, such as one with `(?i)`. Exact match and a rule that only looks for text use none of these libraries and no pattern.
- Exact match and basic rules are the two that are used. The other five hardly run.
- Code evaluators already run Python in a sandbox, on every install that has an NLP service.

## Decision

1. **A program per evaluator.** `exactCheckProgramOf` in the evaluator contract writes the Python from the stored settings. A setting is written as a JSON string, which is also a Python string, so its text cannot become code.
2. **Same type, same settings, same result.** Nothing stored changes. Every place that runs one of these evaluators uses the program: a saved evaluator, an API call by type, an online evaluation, an experiment, a workflow and a scenario.
3. **Our own process answers what it can judge as the program does.** The code of a check, and the names and types of its inputs, are compared with the program its settings write. When they are the same, `directAnswerOf` in the evaluator module answers `langevals/exact_match`, `langevals/basic` and the three context checks in TypeScript, with no sandbox and no call to another service. A saved code evaluator that holds one of these programs is answered the same way. When a member changes the code, it is their code and the sandbox runs it. Nothing new is stored for this. The list has one entry per check, so another check is one entry. A check stays with the sandbox when:
   - a basic rule with a regular expression is reached. A pattern that is only words, or words with `|` between them, is plain text and is answered here;
   - the texts are too long together: over 30,000 characters for an exact match, over 250,000 for basic rules;
   - there are over 200 basic rules, or the code is over 100,000 characters;
   - the searches of all rules together could take long. Each word a rule looks for costs the length of the text times the length of the word plus 8, and the check stops here when the sum passes 20 million;
   - the contexts of a context check could take over about 20 ms to compare. Five retrieved and five expected contexts of 1,500 characters each are answered here with the default measure. Jaro and Jaro-Winkler cost more, so they reach the limit at about 400 characters. The number of pairs, the characters and the table each comparison builds all count, empty contexts too, and the counting stops at the limit;
   - Python and TypeScript could disagree: JSON nested more than 900 deep, a whole number too large for a float, or a rule whose value holds half of a character.
4. **Its own run, not a customer's.** This and the next points are about the checks the sandbox runs. The program is ours, so its run gets no run key, no project secret and no trace. The sandbox stops it after 30 s.
5. **Guardrails run as code too, except on a streamed chunk.** The gateway gives a guardrail 12 s on a request or a response, and an API call gives it 28 s. The sandbox stops a guardrail's check after 10 s. That limit is on the program alone. Loading the guardrail, and a project's function that is not ready yet, come on top of it, so the gateway's 12 s can end first. A check waits up to 5 s, half of its own limit, for a turn. A check that gets none, runs out of time, finds no room or cannot reach the sandbox has no verdict, and langevals is not asked. At the gateway a guardrail that fails closed then answers the retryable `503`, not a block, and one that fails open lets the call through, listed as failed open. An API call answers by [ADR-282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md) and does not start a check that timed out again: the same rule on the same texts takes as long. The gateway waits only 50 ms for a streamed chunk. Our own process answers a chunk in well under 1 ms. In the sandbox one check alone takes 63 ms, so every chunk would go through unread, and langevals keeps answering the checks that need it.
6. **A guardrail runs on the shared NLP service, not on the project's function.** On Cloud each project has its own function. It is created on first use, updated on the first run after a deploy that changes its image or settings, and deleted after 7 idle days, and the first run waits up to 30 s for each. A guardrail cannot wait that long, and it needs no function of its own, because the program is ours. `executeFixedProgramSync` in the workflow module runs it on the one shared service, the same that detects languages ([ADR-281](./281-language-detection-runs-in-nlpgo.md)). It takes the program, the texts it reads and its time limit, and builds the run itself, so no project key, secret or other graph can be sent there. When the shared service cannot be reached, answers with a failure or has no room, the project's own function gets the run. Where one NLP service serves every project, nothing changes. Online evaluations and experiments stay on the project's function, so their load never delays a guardrail.
7. **langevals answers where the code engine cannot run the program at all**: no NLP service, code blocks switched off, no Python, a sandbox without the library, or settings the evaluator does not accept. A timeout, a connection error or a failed run does not fall back. It fails by the rules a langevals failure has: an engine that cannot be reached, is starting, has no room for the run or gives it no turn in time is tried again later, and a timeout or a failed run is not. Texts over the engine's size limit skip the evaluation. An exact match with no output or no expected output is refused, as langevals refused it. The same program in a saved code evaluator fails with `CodeVariableMissing` instead, as every code evaluator does.
8. **Whether langevals answered is only logged**, with the project id and the reason. The texts are not.
9. **Four libraries join the sandbox**, pinned to the versions langevals judged with. Customers' code can import them too, and the docs list them.
10. **The context checks compare with `rapidfuzz`, as langevals does.** Our own process has the same four measures in TypeScript, on whole characters. Only a closeness of 0.5 or more counts, so a pair stops being compared once it cannot reach that, and a context at its first match. The contexts reach the program as the list of texts langevals is sent.
11. **`ragas/sql_query_equivalence` is not one of them.** It asks a model whether two queries are equal, so it moves with the RAGAS evaluators. An online evaluation of it skips a trace without its mapped expected contexts, as every evaluator does with a mapped field the trace lacks. v3.37.0 judged it without the table schemas. A verdict on part of the data reads as bad quality, so the skip stays.

## How the verdicts were compared

224 cases: the ones in langevals' own tests, and more at the edges. langevals' answers are recorded in `exact-check-verdicts.json` (95) and `context-check-verdicts.json` (129), in `modules/evaluator/contract/src/__tests__/fixtures/`. Status, score, verdict and details are the same in all of them.

- A test in the contract writes each program and runs the ones that need only Python against the record.
- A test in `services/langevals` runs the real evaluators against the record, and the programs that need a library.
- A test in the evaluator module gives the 129 recorded context cases to the TypeScript answer. Status, score and details are langevals' own in all of them.
- A test in the evaluator module judges about 70 texts against each other with every exact match setting, and plain rules on texts with quotes, line breaks and accents, in TypeScript and with the Python program. It fails on any difference.

While this was built, the two were also compared on the record and on generated texts. All 42 recorded exact match cases, and the 13 of the 22 basic ones that are answered in our process, gave langevals' answer. 240,000 generated exact match pairs and 120,000 generated basic checks gave no difference. About 2% of those pairs and 22% of those basic checks, which had many patterns, were left to the sandbox.

The context checks were also compared with the langevals evaluators on generated contexts: 28,800 runs over the three checks and four measures, with edited copies, accents, emoji and very short texts. Score and details were the same in all of them.

Two texts can differ, never a verdict:

- An error from the program leads with Python's class, such as `error: missing )`, where langevals gives the message only.
- When a trace has no input or no output, a failed `langevals/basic` rule quotes `""` where langevals quoted `"None"`.

## How long a check takes

In our own process an exact match or a basic rule on a short text takes under 0.1 ms. The process answers no one else while it judges, so the limits keep one check under about 20 ms. Measured at the limits on Node 24 on a busy machine, the best of nine runs of texts chosen to be slow:

| Check at its limit                                                  | Time  |
| ------------------------------------------------------------------- | ----- |
| Exact match, two JSON lists of small numbers with one very long one | 15 ms |
| Exact match, two texts of digits of another script                  | 7 ms  |
| Basic, one rule of 300 characters on a text of 65,000               | 18 ms |
| Basic, 8 rules of 2 characters on a text of 250,000                 | 15 ms |
| Basic, 200 rules of 2 characters on a text of 10,000                | 16 ms |

The middle run of the nine took up to 33 ms, as the machine was shared. Without the limit on all searches together, 1,000 short rules on a text of 250,000 characters took 1.7 s.

The rest of this section is about the sandbox. Measured on the built NLP service held to 1 CPU and 1 GiB, over HTTP, each check with its Python process started:

| Checks at once   | `langevals/basic`, middle and 95% | `langevals/valid_format` for SQL, middle and 95% |
| ---------------- | --------------------------------- | ------------------------------------------------ |
| 1                | 63 ms, 74 ms                      | 123 ms, 142 ms                                   |
| 8                | 713 ms, 811 ms                    | 1.3 s, 1.5 s                                     |
| 16               | 1.5 s, 2.0 s                      | 2.8 s, 3.7 s                                     |
| 32, half waiting | 3.0 s, 5.0 s                      | 5.5 s, 9.0 s                                     |

That is about 11 `langevals/basic` checks a second for each CPU, or 6 SQL checks. The shared service on Cloud has two replicas of one CPU each, so about 22 or 12 a second for all guarded projects together. A call guarded on its request and its response takes two. Each replica runs 4 at once, and the rest wait for a turn. Nothing limits what one project may use of it.

So a busy service adds seconds to a guarded call, and at 32 at once a slow check comes near the 10 s limit. The start of a project's function on Cloud is not in these numbers. They were measured with 16 runs allowed at once.

Long contexts take longer. A context check compares every retrieved context with every expected one. With 20 retrieved and 10 expected contexts of 20,000 characters each, none of them alike, the program alone takes about 2 s, and up to 3 s on a busy machine. Twenty pairs of 100,000 characters take about 4 s. Much larger inputs still reach the 10 s or 30 s limit, and then have no verdict.

## Alternatives

- **All seven only in TypeScript.** Python's regular expressions, `sqlglot` and `markdown` have no equal there, a slow pattern would hold the whole process, and long contexts take seconds.
- **All seven in the sandbox.** One path less, but an exact match would start a Python process to compare two short texts, and could not answer a streamed chunk.
- **A field that says the code was not changed.** It would need a migration and could be wrong. Comparing the code with the program cannot.
- **A route in the NLP service, as language detection has.** The checks would be fast enough for a streamed chunk, but the program would not be the one a person can read and edit once the evaluator becomes a code evaluator.
- **Turn saved evaluators into code evaluators at once.** That needs the code engine to answer a skip and a guardrail on a streamed chunk, and it uses the move that retires the language detector, which is still in review. It is the next step.

## Consequences

- Exact match, plain basic rules and context checks of usual length put no load on any service, and work on an install with no NLP service.
- The direct checks exist twice, in Python and in TypeScript. A change to one program has to be made in both; the test that compares them fails until it is.
- The load of the other checks moves from langevals to the NLP service. Each one starts a Python process, about 14 MB each. The service runs 4 at once for each CPU of its limit, at least 2, or the number in `NLPGO_ENGINE_CODE_BLOCK_MAX_CONCURRENT_RUNS`; the rest wait (langwatch/langwatch#11245). With the chart's 1 CPU that is 4 at once. A guardrail starts before a check from the queue, which waits behind the runs somebody waits for. A check that gets no turn in half of its time, 15 s or 5 s for a guardrail, is tried again later; a guardrail's has no verdict instead. An install with many of these checks gives the service more replicas. On Cloud, a project with one of these checks gets its own Lambda.
- The NLP image grows by the four libraries and their bytecode. The image compiles them once, because the runtime writes no bytecode.
- An app newer than its NLP service finds no `sqlglot`, `markdown`, `jsonschema` or `rapidfuzz` in the sandbox, and langevals answers those checks until the service is updated.
- On Cloud the first online evaluation after a project's function is created or updated waits until AWS has it ready, up to 30 s. A guardrail waits for that only when the shared service did not take its run, and follows its failure mode when time runs out.
- The shared service gets the load of every guarded project's checks. On Cloud it runs two replicas on different nodes. If the checks a second above are no longer enough, it needs more replicas or a limit for each project.
- langevals can go for these seven once the other checks on streamed chunks have another answer and saved ones are code evaluators.

## References

- [`modules/evaluation/specs/exact-checks-on-code-engine.feature`](../../../modules/evaluation/specs/exact-checks-on-code-engine.feature)
- [ADR-242](./242-online-code-engine-runs-inline-code-with-named-variables.md): the code engine
