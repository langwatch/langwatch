# ADR-292: No LLM judge and no exact check falls back to langevals

**Date:** 2026-12-27

**Status:** Accepted. Amends [ADR-238](./238-online-llm-judge-runs-in-typescript.md) and [ADR-287](./287-exact-checks-run-on-the-code-engine.md).

> One line: an LLM judge runs in the evaluation module, except on Azure for now (decision 7), and an exact check that cannot run on a server is an error that says why.

## Context

- ADR-238 ran the LLM judges in TypeScript only while a project had `release_online_evaluations_editor` on. Off, or when the flag could not be read, langevals judged.
- ADR-287 left langevals two exact checks: a streamed chunk that needs the code sandbox, and a server whose sandbox cannot run the program.
- langevals is going away, so a fallback to it has to go first.

## Decision

1. **The flag no longer decides where a judge runs.** It still decides what it says elsewhere: the editor and the extra questions of a judge on a decision model. Whether a guardrail call with no verdict passes is decided by `release_guardrails_block_unjudged` (ADR-282). An LLM judge reads the corrections saved with its evaluator and the files of the trace whatever the flag says.
2. **A judge saved with no engine runs as the judge its type and settings name.** Such an online evaluation was saved by an earlier release.
3. **The competitor blocklist is answered in our process**, as exact match and plain basic rules are. It is the one check of the sandbox a streamed chunk has a use for. Names our process does not compare as Python does stay in the sandbox.
4. **A check that cannot run is an error.** Its text names what is wrong: the settings, a streamed chunk, no NLP service, code switched off, no Python, or a missing library. The gateway shows that text.
5. **An LLM judge never goes to langevals, also on a server with no NLP service.** Such a server names no NLP service, or one whose name does not resolve; exact checks, code evaluators and workflows read it the same way. The judge then answers that it needs one. A queued exact check whose service name does not resolve is tried again first. Decision 7 is the one exception.
6. **A guardrail on a check or a judge that cannot run blocks**, whatever the flag says. So does one on a code evaluator or a workflow, where the server has no NLP service, no Python, or running code switched off. One that ran and failed keeps the flag's rule, and so does one whose NLP service is only down. A call to the evaluate API answers `passed: false`, as for a timeout. A gateway guardrail set to fail open still lets the call through.
7. **A check on an Azure model stays on langevals while the flag is off, for now.** A guardrail's check stays there with the flag on too, so that the editor does not move it: one called over the API or an SDK while `release_guardrails_block_unjudged` is off, and one on a virtual key always. On a server without the NLP service it would otherwise start to block. The NLP service calls a gateway, a proxy or a deployment address on the route it serves, with the provider's API version and extra headers (`specs/ai-gateway/azure-own-addresses.feature`). The checks below still go to langevals, and move over in a later change. This covers the LLM judges, the comparisons, the RAGAS checks and the retired checks langevals still has. A judge with several messages, examples, files, prompt conditions or a setting langevals does not know is judged in our process, and so is every check on a server that names no langevals. So is a judge whose prompt names the conversation or the expected output. A prompt that names any other field reaches langevals as it is written, as before. A check with no model of its own that asks the project's model is read on that model. The judge of a retired check goes to langevals too, under the same rule. A decision model is never sent there. RAGAS answer relevancy is judged in our process, as langevals cannot compute its embeddings with the installed library. A sentiment check runs as its judge, as langevals answers it with embeddings alone. An address on Azure's own hosts that ends in `/openai` or `/openai/v1` is sent without that ending, as the gateway does. The exception ends when these checks are sent to the NLP service with the flag off too, which has to come before langevals is removed.

## Consequences

- A gateway guardrail on streamed chunks that runs a check which needs the sandbox gives no verdict: a pattern our process does not match itself, a format check, or a context check on long texts. A pattern it does match, such as a plain word, still blocks a chunk. The gateway lets the chunk through and names the guardrail as failed open, as it did when langevals did not answer within 50 ms.
- A self-hosted installation with no NLP service, or with code switched off, no longer has those exact checks. Exact match, basic rules without a pattern and the competitor blocklist need neither, except for names in other alphabets than Latin and texts over the limits of our process.
- An app newer than its NLP service gives an error for the format checks, and the context checks on long texts, that need a library, until that service is updated.
- A judge's result on a project with the flag off comes from the same prompt and model, through our own call. It can differ where the evaluator holds corrections or the trace holds files, which langevals was not given.
- The judge gets the saved temperature and token budget, as with the flag on. The saved reasoning effort reaches only the OpenAI models that always reason, such as `gpt-5-mini`. `top_p`, `seed` and the two penalties are not sent.
- A self-hosted installation needs the NLP service for LLM judges, whose model calls go through its proxy.

## Alternatives

- **Run a member's pattern in our process on a streamed chunk.** A slow pattern would hold the process for every request.

## References

- [`modules/evaluation/specs/exact-checks-on-code-engine.feature`](../../../modules/evaluation/specs/exact-checks-on-code-engine.feature)
- [`modules/evaluation/specs/online-evaluation-llm-judge.feature`](../../../modules/evaluation/specs/online-evaluation-llm-judge.feature)
