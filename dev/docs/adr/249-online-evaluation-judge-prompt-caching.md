# ADR-249: Prompt caching for online evaluation judges

**Date:** 2026-12-15

**Status:** Proposed

## Context

An online evaluation's LLM judge (ADR-236, ADR-238) runs once per matched trace. That can be
thousands to millions of calls a day on one monitor. Every call repeats the same judge
instructions and the same verdict tool. It often repeats the same customer content too: the
common case is an agent's system prompt carried in every trace, which is usually far longer than
the instructions.

Before this decision none of that was cached:

- The judge called nlpgo's `/go/proxy/v1` chat route through the OpenAI-compatible SDK. nlpgo uses
  the AI gateway's in-process dispatcher, which skips the gateway pipeline and with it the default
  Anthropic breakpoint.
- The chat dialect dropped message-level `cache_control` on translated lanes, and the SDK did not
  report cache writes.
- The evaluator's prompt went in the system turn and every mapped value in the user turn, so no
  repeated customer content sat in a stable prefix.

The instructions and tool alone are about 300 tokens. That is under the 1,024 token minimum, so
caching them saves nothing.

## Decision

Caching is automatic. There is no setting, and nothing to mark in the mapping.

1. **Request layout.** The judge sends, in order:
   - the instructions as the system turn;
   - the verdict tool;
   - the user turn as two parts. The first part is the stable context: one section per variable
     whose value repeats across traces. The second part is the per-trace content and the task.

   Nothing that changes per trace comes before the stable part. A prompt placeholder naming a
   stable variable is filled with a pointer to its section, so the value is sent once. Two traces
   with the same stable values send a byte-identical prefix. A stable value over half of what the
   system turn and the task as written leave of the token budget is cut keeping both ends, and
   the per-trace content never gets less than its minimum. With too little room for both, the
   stable block is left out. The cut reads only the values, the system turn and the task, so it
   is the same on every trace. The judge reads stable values from the
   statement's variables, since a built-in evaluator's data keeps only its declared fields.

2. **Which variables are stable.** A rules function reads the monitor's match plan. A selected
   variable is stable when its expression, alias aside, reads only system-category attributes:
   keys ending in `system_prompt`, `system_instructions`, `system_message` or `system`, such as
   `Attributes['app.system_prompt'] AS system_prompt`. It is not stable when it also reads a
   per-trace column, another attribute or an app function.
   The judge also adds the trace's own system instructions, from the matched trace's spans, as
   the stable variable `system_instructions`: the `gen_ai.system_instructions` of the earliest
   span that carries any. They are read at match time like the input and output, so LangWatchQL
   keeps removing content keys from `Attributes` and no column is added. A selected stable value
   with the same text sends them once. They take the same truncation rule. They are context, not
   content: a trace whose input, output and contexts are empty is still skipped with "No content
   to evaluate", whatever its system instructions.
3. **How long the cache lasts.** A rules function picks the lifetime from the monitor's settled
   runs in the last hour. The count comes from the Redis buckets the error rate already keeps
   (`MonitorErrorRateRepository.countRuns`), so it costs one `HMGET`. A read that fails or takes
   over 500 ms counts as zero runs, so a lost Redis connection never holds the judge back:
   - 12 or more runs, one every five minutes: a five-minute marker (write at 1.25x the input
     rate);
   - 4 to 11 runs: an hour-long marker (write at 2x);
   - 3 or fewer: no marker.

   Only runs the error rate counts have a rate: an on-message monitor's, not a guardrail's or a
   manual run's. Those never get a marker, and the count is not read for them.

   The marker goes only on a stable block the monitor already sent in the last hour. The judge
   looks up the SHA-256 digest of the block in Redis before the call (the same 500 ms deadline,
   failure reads as not sent), and records it with its send time (`SET ... PX 3600000`) only
   after the provider answered. The lookup counts a block only when that send time is under an
   hour old, so a write Redis ran late after an outage cannot stretch the window, and a
   write keeps the newer of the stored and incoming send times (one Lua script), so a late write
   never replaces a newer one. A call refused
   before it reached the provider records nothing. An agent
   whose system instructions change on every trace, with the user's name or the date in them,
   therefore never pays the write premium for a cache it cannot read. A repeating block costs one
   unmarked run per hour.
   Under the provider minimum, Anthropic ignores the marker at no cost.

4. **The contract.** `judgeStructured` takes `promptCache: { key, ttl? }` and a `cacheBreakpoint`
   mark on a text part. The key is `<projectId>:<monitorId>` (a test run uses
   `<projectId>:draft`). Without `ttl` no marker is sent.
5. **Anthropic and Bedrock.** A Claude call with a `ttl` on `anthropic` or `bedrock` goes through
   nlpgo's Anthropic Messages route (`/go/proxy/v1/messages`) with the Vercel Anthropic SDK. The
   SDK puts `cache_control: {type: ephemeral, ttl}` on the marked part, or on the system turn when
   no part is marked. The Messages route forwards Anthropic bodies byte for byte and translates
   Bedrock to Converse with a `cachePoint` of that lifetime, on the public and private-endpoint
   lanes alike. A call without a `ttl`, and any other model, stays on the chat route. The Converse
   lane sends cache points only to models Bedrock caches for (Claude and Nova, as bifrost's
   `BedrockModelSupportsCachePoints` decides); markers aimed at gpt-oss, Llama or Mistral are
   dropped there, as bifrost's own Bedrock lane does. The check, and the 1h lifetime, read the id
   the model dispatches as; only when a deployment map turns it into an application inference
   profile or provisioned model ARN, which names no model, does the requested model decide. A Claude name mapped to Nova therefore gets 5m points.
6. **OpenAI.** The chat route sends `prompt_cache_key` with the key, and OpenAI caches the prefix
   on its own. A key over 64 characters is sent as its SHA-256 digest. GPT-5.6 and later, the
   models that bill cache writes at 1.25x, end the prefix they cache at the last user message, so a
   stable part before per-trace text is never read back. There, a call with a `ttl` sends the
   stable part with `prompt_cache_breakpoint` and `prompt_cache_options`, both `explicit`: the
   write covers only that part. Older models refuse the marker and get none. OpenAI sets the
   lifetime itself (30 minutes by default), whatever `ttl` asks for.
7. **Cost.** The Anthropic SDK reports cache writes. `judgeUsageOf` splits uncached input, cache
   reads and cache writes. Hour-long writes are priced at the hour-long write rate, five-minute
   writes at the default write rate. The lifetime priced is the one the provider reported in the
   `cache_creation` breakdown of its usage, which Anthropic and every Bedrock lane of the
   Messages route send; without a breakdown no write is priced as hour-long. The spend ledger
   records the reported hour-long writes as `cache_creation_1h_tokens`. The editor's cost strip shows the share of the monitor's
   judge input served from the cache, from real usage only.
8. **The chat dialect.** Before translation, the gateway lifts a message-level `cache_control`
   onto that message's last content block. Markers that OpenAI-dialect clients send therefore
   reach Anthropic and Bedrock. Any marker in a chat body counts as client intent, so the
   gateway's default breakpoint backs off, as it already did on the Messages dialect.

## Rationale / Trade-offs

The Messages route was chosen over teaching the dispatcher the gateway's cache step. It already
carries block-level breakpoints, the hour-long lifetime on Bedrock and the cache-write count. The
caller also knows where its stable prefix ends, while a default step can only guess.

Each lifetime pays only when the next call lands inside it:

- A five-minute write costs 0.25x extra and each read saves 0.9x, so one call every five minutes
  repays it.
- An hour-long write costs 1x extra, so it needs about two reads an hour. The threshold of four
  runs keeps a margin.
- Below that, no marker means no write premium. OpenAI's cache is free, so its key is always
  sent.

Stable variables are found from the query, not chosen by the user, so every monitor gets the
layout without a setting. The rule is narrow: a variable it misses stays in the per-trace part,
which is correct, only less cached.

## Consequences

- Claude judges with enough traffic now use the Messages route; a defect there affects every such
  judge. Vertex Claude and other providers are unchanged.
- A decision-model judge (OpenAI Decisions API), the langevals fallback and monitors on the legacy
  field mappings (no match plan) get the key and the lifetime but no stable block.
- Every TypeScript LLM judge run now reads the agent's system instructions when the trace carries
  them. The verdict can take them into account, and a monitor under four runs an hour pays for
  those tokens with no cache to offset them. The editor's cost estimate does not count them yet.
- A monitor's first runs after an edit start a new count, so they run without a marker until the
  rate builds up again. The edit changes the prefix anyway.
- A judge run whose rate earns a marker makes two more Redis round trips: the lookup of its
  stable block before the call and the record after it.
- Clients of the gateway chat route that put markers on messages now get them honoured, and no
  longer get the gateway's top-level default beside them.

## References

- Related ADRs: ADR-236 (judgeStructured), ADR-238 (TypeScript LLM judge), ADR-243 (cost
  estimate), ADR-193 (disjoint usage).
- Specs: `modules/evaluation/specs/online-evaluation-llm-judge.feature`,
  `modules/model-provider/specs/model-provider-judge-structured.feature`,
  `specs/ai-gateway/cache-token-telemetry.feature`.
