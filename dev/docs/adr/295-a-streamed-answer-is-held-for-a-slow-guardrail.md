# ADR-295: A streamed answer is held for a slow guardrail

**Date:** 2026-12-26

**Status:** Accepted

> One line: when a guardrail on the answer needs longer than the 50 ms of a stream chunk, the gateway **reads the whole streamed answer, has it judged, and only then sends it**, so the guardrail can block.

## Context

- Guardrails after the model call ran on answers that were not streamed. On a streamed call they were skipped.
- A guardrail on each streamed chunk has 50 ms per chunk and lets the chunk through without a verdict. Only exact checks answer in that time. Decision models, PII Detection and code never judged anything there.
- Most agents stream, so an agent could have a guardrail on its answer that never blocked.

## Decision

1. **What is held.** A streamed call is held when its key has a guardrail after the model call, or a saved chunk guardrail whose check cannot judge a chunk. The control plane marks the second kind with `checks_whole_answer` in the key's configuration. A key with neither streams as before.
2. **What judges a chunk.** Only an exact check that runs in our own process, within 50 ms: a competitor blocklist in Latin letters, and text rules without a pattern, or with one of only words such as `refund|voucher`. An exact check that needs the code sandbox is held like a model: a format, any other pattern, contexts, a name in another alphabet, more than 200 rules, or words that take over 20 ms to look for in 5,000 characters. The type and the settings decide it when the key's configuration is written, never the text of a chunk. New chunk guardrails can only be the ones that judge a chunk, whether they name an evaluator or an online evaluation.
3. **What is judged.** The guardrail gets the same text as on an answer that is not streamed: the text and tool calls of every choice, on chat completions, Responses, Anthropic messages, Gemini and streamed transcriptions. The limit is the same, 12 seconds, or 15 for PII Detection.
4. **What the caller gets.** On a pass, the provider's chunks byte for byte. On a block, HTTP 403, and no part of the answer. Without a verdict, HTTP 503 when the key fails closed, also when the evaluator ran and returned an error; when it fails open the answer is sent and the span names the guardrail. A chunk guardrail that is held keeps its rule: without a verdict the answer goes through.
5. **Keep-alive.** The gateway sends no headers for the first 45 seconds (`NON_STREAMING_HEARTBEAT_INTERVAL_SECONDS`), so most refusals keep their HTTP status. After that it sends the stream headers and a keep-alive every 15 seconds, since proxies and clients drop a stream that is idle for 30 to 60. A keep-alive is an SSE comment line. On the Gemini routes it is an empty line, because Google's SDKs do not skip comments.
6. **A refusal after the headers** is an `event: error` frame, and a JSON error line on the Gemini routes: Google's JavaScript SDK reads an error frame as an empty answer and raises on the JSON line. The OpenAI, Anthropic and Google SDKs were run against both.
7. **Memory.** One answer can take 8 MiB and one gateway process can hold 64 MiB, both configurable. An answer over a limit is refused with 503, or sent on as it streams when the key fails open. It never counts as a pass. The limits count the frames as the provider sends them, 200 to 400 bytes for a chat token, so 8 MiB is about 20,000 to 40,000 tokens. Both are logged with the counts and add to `gateway_guardrail_hold_limit_total`.
8. **Measuring.** Time to first token stays the provider's, on the model span. The hold is recorded apart, on the span and in `gateway_guardrail_hold_seconds`.
9. **Cost.** The provider has generated the answer, so a refused one is recorded as failed with its tokens and their cost, streamed or not. Most providers send the usage last, so an answer refused before its end, by a limit or an exact check, is read to the end without being kept. The caller gets the refusal after that.
10. **A2A streams** are not held. An event of an agent can be minutes apart from the next, so each event is judged on its own and blocks on its own.

## Rationale / Trade-offs

- The caller waits for the whole answer and then for the check, up to about 12 seconds more. That is accepted: a guardrail that cannot block is worse.
- Rejected: judging the answer after it was sent. The caller already has it.
- Rejected: judging pieces of the answer while the rest is held. Each piece costs a model call, and a judge that reads half an answer gives a different verdict.

## Consequences

- Keys that have such a guardrail lose streaming on the deploy that ships this.
- Each held answer is kept in the gateway's memory. A pod's memory limit has to leave room for at least twice `LW_GATEWAY_GUARDRAIL_HOLD_MAX_TOTAL_BYTES`, since the kept bytes are copied while an answer grows and while it is checked.
- The control plane marks a refusal without a verdict with `no_verdict` beside `decision: "block"`. An old gateway ignores the mark and answers 403. `retryable` beside it says that every guardrail without a verdict failed for a passing reason, such as a rate limit.
- A streamed transcription on a model that ignores `stream` (`whisper-1`) answers JSON. After a hold of more than 45 seconds that JSON follows the keep-alives under the stream's content type.
- The control plane decides which chunk guardrails are held when it writes a key's configuration. When a label moves from an exact check to a model, or a text rule gets a pattern, a gateway keeps the old mark until it reads the configuration again, and the chunks go through unjudged until then.
- A save, a label or a publish that gives a chunk guardrail a slower evaluator is not refused: the guardrail still checks, on the whole answer, and its keys lose streaming.
- During a rollout an old gateway ignores the mark and behaves as before. A new gateway with an old control plane sees no mark and holds only for guardrails after the model call.

- A chunk of far over 5,000 characters, against a list just under the limit, can still take too long. It goes through and the span names the guardrail.

## Open: exact checks on chunks

These exact checks still make one call to the control plane per chunk. Two ways to end that, neither built. The choice waits for a count of the chunk guardrails in use:

- hold the answer for them too, which takes streaming away from those keys;
- run them inside the gateway, which keeps streaming and needs a second implementation of each check in Go.

## References

- `specs/ai-gateway/held-streams.feature`, `modules/gateway/specs/gateway-guardrail-evaluators.feature`
- [ADR-285](./285-a-gateway-guardrail-names-its-evaluator-and-label.md), [ADR-287](./287-exact-checks-run-on-the-code-engine.md)
