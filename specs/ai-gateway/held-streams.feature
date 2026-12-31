Feature: A streamed answer is held until its guardrails have judged it
  A guardrail that needs longer than 50 ms cannot judge a stream chunk by chunk. When a key has one
  on the answer, the gateway reads the whole streamed answer, has it judged, and only then sends it
  (ADR-295). Applies to chat completions, Responses, Anthropic messages, Gemini and
  transcriptions. An A2A stream is judged event by event instead (a2a-proxy.feature).

  Rule: The answer is held only when a guardrail needs all of it

    @unit
    Scenario: a slow chunk guardrail holds the streamed answer
      Given a key whose chunk guardrail is marked "checks_whole_answer" and has no response guardrail
      When a call streams
      Then the whole answer is judged once, as a response, and nothing is sent before the verdict
      And without a verdict the answer is sent, as a chunk guardrail always lets it through

    @unit
    Scenario: a key without a slow guardrail streams as the model writes
      Given a key whose only guardrail on the answer is a chunk guardrail that is not marked "checks_whole_answer"
      When a call streams
      Then each chunk is judged within 50 ms and sent at once

    @unit
    Scenario: a chunk guardrail that blocks inside a hold refuses the whole answer
      Given a key with a response guardrail and a chunk guardrail that is not marked
      When the chunk guardrail blocks a chunk
      Then the caller gets 403 "guardrail_blocked" and no part of the answer
      And the rest of the provider's stream is read, not kept, for the usage at its end

  Rule: The verdict decides what the caller gets

    @unit
    Scenario: a passing check releases the streamed answer unchanged
      Given a held answer with text, tool calls, a finish reason and usage
      When its guardrails pass it
      Then the caller receives the provider's chunks byte for byte, in order, as text/event-stream

    @unit
    Scenario: a failed check refuses the streamed answer before any of it is sent
      When a guardrail blocks the held answer
      Then the caller gets HTTP 403 "guardrail_blocked" with the guardrail's reason and no chunk
      And the spend record states the tokens the provider counted

    @unit
    Scenario: no verdict on a held answer follows the key's setting
      When the guardrails of a held answer give no verdict
      Then a key that fails closed answers 503 "guardrail_upstream_unavailable"
      And a key that fails open sends the answer and records the fail open on the span

    @unit
    Scenario: an evaluator that could not judge is a 503 with its reason
      When the control plane refuses the call and says no guardrail had a verdict
      Then the caller gets 503 "guardrail_upstream_unavailable" with the reason
      And it is to be retried only when the control plane says the call may pass the next time
      And a key that fails open lets the call through

    @unit
    Scenario: a provider that breaks off while held is reported as its error
      When the provider's stream ends in an error before the answer is complete
      Then the caller gets that error, no part of the answer, and no guardrail runs

    @unit
    Scenario: a caller that hangs up stops the check
      When the caller hangs up while the answer is held or judged
      Then the provider's stream is closed and the check stops

  Rule: A long hold does not look like a dead connection

    @unit
    Scenario: a long hold is kept alive, and refused inside the stream
      Given a hold that is longer than the gateway waits before it sends headers
      Then the caller gets 200 with text/event-stream headers and a keep-alive every 15 seconds
      And the keep-alive is an SSE comment line, or an empty line on the Gemini routes
      And a refusal after that is an "event: error" frame, or a JSON error line on the Gemini routes

  Rule: Held answers take a bounded amount of memory

    @unit
    Scenario: an answer over a hold limit is refused, or sent on unjudged when the key fails open
      Given one answer over 8 MiB, or answers over 64 MiB held by one gateway
      Then a key that fails closed answers 503 "guardrail_upstream_unavailable"
      And the spend record states the usage the provider sent at the end of the answer
      And a key that fails open sends the answer as it streams and records which guardrails did not judge it
      And a warning is logged with the bytes and the number of answers held

    @unit
    Scenario: a hold and a reached hold limit are counted
      Then "gateway_guardrail_hold_seconds" has how long the answer was held, by outcome
      And "gateway_guardrail_hold_limit_total" counts the answers a limit was reached for
      And "gateway_guardrail_held_bytes" is what the gateway holds now
      And the model span keeps the provider's own time to first token
