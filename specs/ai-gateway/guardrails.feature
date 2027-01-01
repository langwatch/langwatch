Feature: Guardrails wrap every gateway dispatch

  # All scenarios in this file describe gateway data-plane guardrail
  # invocation (pre-request block/modify, post-response block/modify,
  # per-chunk streaming guardrails, fail-open/closed config). Implemented
  # in Go (services/aigateway/) — out of scope for the TS parity check,
  # except the control-plane scenarios tagged @unit, bound in the gateway and
  # evaluation modules.

  The gateway calls LangWatch's guardrail service before dispatch (`request`),
  after response (`response`), and optionally per-chunk on streams
  (`stream_chunk`). Verdicts are allow | block | modify. A blocked request
  never reaches the provider (no cost, no log).

  See contract.md §4.6, §7b.

  Background:
    Given a VK with:
      | direction     | guardrail       | on_block    |
      | request       | pii-detector    | block       |
      | response      | hallucination   | flag (warn) |
      | stream_chunk  | profanity       | block       |

  Rule: Request-direction guardrails run pre-dispatch

    @integration @unimplemented
    Scenario: request with PII is blocked before reaching the provider
      When I POST /v1/chat/completions with a message containing "SSN: 123-45-6789"
      Then the gateway calls POST /internal/gateway/guardrail/check with direction=request
      And the verdict is "block" with policies_triggered: ["pii-ssn"]
      And the response status is 403
      And the error envelope type is "guardrail_blocked"
      And the upstream provider is NOT called
      And budget-debit is called with status="blocked_by_guardrail" and actual_cost_usd=0

    @integration @unimplemented
    Scenario: request with modify verdict redacts content before dispatch
      Given the guardrail returns verdict=modify with a redacted message
      When I POST /v1/chat/completions with "email is foo@bar.com"
      Then the gateway forwards the modified content ("email is [REDACTED]") to the provider
      And the response span records `langwatch.guardrail.applied=["pii-email"]`

  Rule: Response-direction guardrails can block or flag

    @integration @unimplemented
    Scenario: response with hallucination flag records attribute but does not alter body
      Given the guardrail returns verdict=allow with policies_triggered: ["hallucination"]
      When the provider returns a completion
      Then the client receives the completion unchanged
      And the OTel trace has `langwatch.guardrail.post_flag=["hallucination"]`

    @integration @unimplemented
    Scenario: response-direction block replaces body with a safe error envelope
      Given the post-guardrail returns verdict=block for the response
      When the upstream returns a completion
      Then the client receives 403 with error.type "guardrail_blocked"
      And the completion was NOT forwarded to the client
      And the spend record is failed, with the tokens and the cost of the answer the provider generated

    @integration @unimplemented
    Scenario: response-direction modify rewrites the assistant text in place
      Given the post-guardrail returns verdict=modify for the response
      When the upstream returns a completion
      Then the first choice.message.content (or first text block on /v1/messages) is replaced with the rewritten text
      And the redaction is transparent to the client (no error, no warning header)
      And the OTel trace has `langwatch.guardrail.post.verdict=modify`

    @unit
    Scenario: a response guardrail reads the text and the tool calls of every format
      Given the same answer from /v1/chat/completions, /v1/responses, /v1/messages and Gemini's generateContent
      When the gateway sends it to a response guardrail
      Then the guardrail gets the text of the answer, then the name and the arguments of each tool call
      And it gets every choice of an answer with more than one
      And it gets no reasoning, id or token count

    @unit
    Scenario: a part of an answer the gateway does not know is judged as it came
      Given an answer with a text and a part of another kind, such as a web search the provider ran
      When the gateway sends it to a response guardrail
      Then the guardrail gets the text, then the JSON of that part
      And only reasoning is left out

    @unit
    Scenario: a streamed answer is read as the same answer in one piece
      Given an answer that arrived as a stream of pieces
      When the gateway sends it to a response guardrail
      Then the guardrail gets the text it would get had the answer not been streamed

    @unit
    Scenario: an answer the gateway cannot read is judged as it came
      Given an answer with no text or tool call the gateway knows, or one it cannot read to its end
      When the gateway sends it to a response guardrail
      Then the guardrail gets the whole body

    @integration @unimplemented
    Scenario: post-guardrail fires on /v1/chat/completions AND /v1/messages
      When the post-guardrail returns block on either endpoint
      Then the client receives 403 guardrail_blocked on both surfaces
      And the dispatcher path is identical — no per-endpoint divergence

  Rule: Response-direction fail-open opt-in

    @integration @unimplemented
    Scenario: response-guardrail upstream 503 -> fail-closed by default
      Given POST /internal/gateway/guardrail/check returns 503 on the post-direction run
      When the upstream has already returned a completion
      Then the gateway returns 503 with error.type "guardrail_upstream_unavailable"
      And the client NEVER sees the ungoverned completion text

    @integration @unimplemented
    Scenario: response-direction fail-open via VK opt-in
      Given the VK has `guardrails.response_fail_open: true`
      When the post-guardrail upstream returns 503
      Then the gateway passes the upstream completion through unmodified
      And a warn log is emitted with the VK id and guardrail id
      And the OTel trace has `langwatch.guardrail.fail_open=true`

  Rule: Guardrail latency budget is enforced

    @integration @unimplemented
    Scenario: pre-guardrail exceeding 12 seconds times out and the request fails closed
      Given a request-direction guardrail, not PII detection, is slower than 12 seconds
      When a request arrives
      Then the gateway returns 503 with error.type "service_unavailable"
      And the log records `langwatch.guardrail.timeout=pre`
      And the request does NOT silently bypass the guardrail (fail-closed)

    @unit
    Scenario: the control plane stops a request-direction check at 12 seconds
      Given a request-direction guardrail, not PII detection, whose evaluator is still running after 12 seconds
      When the guardrail check is asked for a verdict
      Then it answers by the deadline that the check has no verdict, which the data plane receives as a retryable 503
      And the evaluator's run is told to stop
      And the check never answers allow

    @unit
    Scenario: a workflow evaluator's engine call stops at the guardrail deadline
      Given a guardrail whose evaluator is a workflow, still running at the check's deadline
      When the check stops waiting for it
      Then the workflow's engine call is aborted with the check's signal
      And the evaluator answers an error result, never a verdict

    @unit
    Scenario: the control plane stops a response-direction check at 12 seconds
      Given a response-direction guardrail, not PII detection, whose evaluator is still running after 12 seconds
      Then a fail-closed guardrail has no verdict, which the data plane receives as a retryable 503
      And a fail-open guardrail allows
      And the evaluator's run is told to stop

    @unit
    Scenario: the guardrail lookups stop at the direction's usual limit whatever evaluator they would have found
      Given a check whose guardrail lookup does not answer
      Then a request-direction or response-direction check answers at 12 seconds that it has no verdict
      And a lookup of the monitor or the evaluator that does not answer follows each guardrail's failure mode

    @unit
    Scenario: PII detection on a request or a response has 15 seconds
      Given a request-direction or response-direction guardrail that runs PII detection and answers after 13 seconds
      When the guardrail check is asked for a verdict
      Then it answers allow when no PII was found and block when some was

    @unit
    Scenario: the control plane stops PII detection at 15 seconds
      Given a request-direction or response-direction guardrail whose PII detection is still running after 15 seconds
      Then a fail-closed guardrail has no verdict, which the data plane receives as a retryable 503
      And a fail-open guardrail allows

    @unit
    Scenario: PII detection beside another guardrail leaves the other its usual limit
      Given a request or a response with a PII detection guardrail and another one that does not answer
      When 12 seconds have passed
      Then the other evaluator is told to stop and PII detection runs on
      And a block by PII detection is the answer, whatever the other's failure mode
      And when PII detection allows, a fail-closed other leaves the check without a verdict and a fail-open other allows
      And a block by the other before its limit stops PII detection at once

    @unit
    Scenario: PII detection reads a request's tools before its messages
      Given a request-direction check with messages, tools and MCP servers
      When PII detection and another guardrail check it
      Then PII detection reads the tools, then the MCP servers, then the messages
      And the other guardrail reads the messages, then the tools, then the MCP servers
      And when a conversation's next turn only appends messages, PII detection's text for it starts
        with the earlier turn's text up to its closing bracket, so only the pieces after it are new (ADR-213 v3)

    @unit
    Scenario: the control plane sets no deadline for a stream chunk
      Given a stream chunk whose guardrail is still running
      Then the check goes on until the data plane cancels it

    @unit
    Scenario: the data plane waits 16 seconds for a request or a response, so the control plane's limit decides
      Given a request or response check that takes longer than the data plane's pooled control plane client allows
      Then the data plane still reads its verdict
      And it stops waiting for a request or a response after 16 seconds, and for a stream chunk after 50ms

    @unit
    Scenario: a fail-open guardrail allows when the deadline passes
      Given a fail-open request-direction guardrail whose evaluator never answers
      When the deadline passes
      Then the check answers allow, with the reason that no verdict came in time

    @unit
    Scenario: an allow that no guardrail granted says why
      Given a fail-open guardrail that gave no verdict, by a timeout or an evaluator error
      When the check answers allow
      Then the answer carries the reason
      And the data plane logs it, counts it as fail open and marks the span `langwatch.guardrail.fail_open=true`
      But an allow every guardrail granted carries no reason and no mark

    @unit
    Scenario: a call refused because its guardrail gave no verdict counts as a block
      Given a request or response guardrail that gave no verdict
      When the key fails closed and the call is refused
      Then `gateway_guardrail_verdicts_total` counts verdict=block, not fail_open
      But a call the key let through counts verdict=fail_open

    @unit
    Scenario: a stream chunk let through without a verdict marks the span and the log
      Given a stream whose chunk guardrail gives no verdict in time, or answers allow with a reason
      When the chunks pass through
      Then every chunk reaches the client
      And the first one is logged as fail open and marks the span `langwatch.guardrail.fail_open=true`
      And later chunks of the same stream add no log line and no event

    @unit
    Scenario: the caller's cancellation reaches the evaluator
      Given the data plane abandons a guardrail check while its evaluator runs
      Then the evaluator's run is told to stop
      And the guardrail fails by its failure mode

    @unit
    Scenario: a guardrail whose code found no free slot follows its failure mode
      Given a guardrail that runs a code or workflow evaluator
      When too many code runs are in progress and its code gets no turn
      Then the check gives no verdict
      And a guardrail that fails closed answers a retryable 503, not a block
      And one that fails open lets the call through, listed as failed open

    @unit
    Scenario: a guardrail check answers by its deadline even when the evaluator ignores the abort
      Given a guardrail's evaluator that never answers and ignores its abort signal
      When the evaluation module's guardrail check reaches its deadline
      Then it answers that the run stopped at the deadline
      And the evaluator's run is told to stop

    @unit
    Scenario: a workflow, custom or code guardrail reads the guardrail's fields as sent
      Given a guardrail whose evaluator is a workflow, a custom evaluator or a code evaluator
      When the guardrail check runs it
      Then the evaluator receives the fields as sent, in the custom data shape
      And a built-in evaluator receives them in the default data shape

    @unit
    Scenario: a cancelled guardrail check aborts the evaluator's call to the analysis service
      Given an evaluator is waiting on the analysis service
      When its caller cancels
      Then the call is aborted and is not retried

  Rule: Multiple guardrails run in parallel

    @integration @unimplemented
    Scenario: 3 request-direction guardrails run concurrently; fastest block wins
      Given three guardrails attached (pii, toxicity, promptinjection)
      When a request arrives
      Then all three are called in parallel
      And the first to return `block` short-circuits the rest
      And the other in-flight guardrail calls are cancelled (ctx cancel)

    @unit
    Scenario: a guardrail that blocks cancels the evaluators still running
      Given two guardrails run for one check and one blocks while the other is judging
      Then the check blocks naming only the blocking guardrail
      And the other evaluator's run is told to stop

    @unit
    Scenario: a guardrail's cost is recorded after the verdict and survives the cancellation
      Given one guardrail blocked and cancelled another
      Then the blocking evaluator's cost is recorded as a GUARDRAIL cost after the verdict

    @unit
    Scenario: a code evaluator guardrail runs with the variables its monitor maps
      Given a guardrail whose monitor runs a code evaluator declaring a "question" variable
      And the monitor maps "question" from the trace input
      When the gateway checks a request whose content is "hello"
      Then the evaluator runs on the code evaluator path, not as a built-in evaluator
      And it receives "question" as "hello", next to input and output
      Because a code evaluator dispatched as a built-in one is never found and the guardrail fails by its mode

    @unit
    Scenario: a workflow evaluator guardrail runs its saved workflow
      Given a guardrail whose monitor runs a saved workflow evaluator
      When the gateway checks a request
      Then the saved workflow runs with the call's input and the mapped variables

    @unit
    Scenario: a guardrail reads a legacy monitor mapping like an online evaluation does
      Given a guardrail whose monitor holds the legacy mapping question = "trace.input"
      When the gateway checks a request whose content is "hello"
      Then the evaluator receives "question" as "hello"

    @unit
    Scenario: a built-in evaluator guardrail keeps the input and output fields
      Given a guardrail whose monitor runs a built-in evaluator
      When the gateway checks a request whose content is "hello"
      Then the evaluator runs as a built-in evaluator over input "hello" and an empty output

    @unit @integration
    Scenario: the gateway runs the oldest enabled guardrail monitor of an evaluator
      Given one evaluator with two enabled guardrail monitors on different version labels
      When the gateway checks a request
      Then it runs the monitor created first, by creation time and then id, on every request

    @unit
    Scenario: the gateway allows a request whose PII detection is switched off
      Given a fail-closed guardrail whose PII evaluator has only switched-off guardrail monitors
      When the gateway checks a request
      Then the request is allowed and no evaluator runs
      And a guardrail on another evaluator without an enabled monitor still follows its failure mode

    @unit
    Scenario: a guardrail whose monitor cannot be read follows its failure mode
      Given a guardrail without an enabled monitor, and a read of its switched-off monitors that fails
      When the gateway checks a request
      Then a fail-open guardrail allows the request
      And a fail-closed one has no verdict, which the data plane receives as a retryable 503

    @unit
    Scenario: PII detection that is not paid for lets the call through whatever the failure mode
      Given a guardrail that runs PII detection, on its evaluator or on a monitor
      And PII detection is skipped because the plan does not include it, its price is not accepted or the server has no PII model
      When the gateway checks a request
      Then the request is allowed on a fail-closed guardrail as on a fail-open one
      And the answer names the guardrail with why its text was not checked
      And PII detection that could not run still follows the failure mode

    @unit
    Scenario: a block wins over a guardrail whose monitor is still being read
      Given a guardrail that blocks beside one whose switched-off monitors are still being read
      When the gateway checks a request
      Then the answer is the block, with its reason

    @unit
    Scenario: the gateway hands the monitor's mappings to the guardrail check
      Given a guardrail whose monitor maps "question" from the trace input
      When the gateway checks a request
      Then the guardrail check receives the monitor's mappings

    @unit @integration
    Scenario: the gateway hands a workflow evaluator's saved workflow to the guardrail check
      Given a guardrail whose monitor runs a saved workflow evaluator
      When the gateway checks a request
      Then the guardrail check receives the evaluator's workflow
      And a guardrail on any other evaluator receives no workflow

    @unit
    Scenario: a guardrail pinned to a label runs the workflow saved at that label
      Given a guardrail pinned to a label of a workflow evaluator
      When the gateway reads the project's guardrails
      Then the guardrail carries the workflow the evaluator holds at that label


    @integration
    Scenario: saving a guardrail again on the same evaluator keeps its saved workflow
      Given a guardrail whose workflow evaluator is already joined
      When the guardrail is saved again without changing its evaluator
      Then the gateway still reads the evaluator's saved workflow
  Rule: Guardrail results appear in gateway logs and Observability

    @integration @unimplemented
    Scenario: guardrail verdicts ship with the trace
      When a request is blocked by a guardrail
      Then the OTel trace has spans for each guardrail call
      And span attributes include `langwatch.guardrail.id`, `langwatch.guardrail.verdict`, `langwatch.guardrail.duration_ms`, `langwatch.guardrail.policies_triggered`
      And the LangWatch trace UI renders the full verdict chain

  Rule: If guardrail service is entirely offline

    @integration @unimplemented
    Scenario: guardrail upstream 503 -> fail-closed by default
      Given POST /internal/gateway/guardrail/check returns 503
      When a request with a required guardrail arrives
      Then the gateway returns 503 with error.type "service_unavailable"
      And the message mentions "guardrail service unreachable"
      And the request does NOT reach the upstream provider

    @integration @unimplemented
    Scenario: fail-open override per VK for non-sensitive tenants
      Given the VK has `guardrail_fail_open: true` flag set
      When guardrail upstream returns 503
      Then the gateway dispatches anyway
      And a warning span attribute `langwatch.guardrail.fail_open=true` is set
      And the trace clearly shows the guardrail was skipped

  Rule: stream_chunk guardrails terminate (not modify) on block in v1

    @integration @unimplemented
    Scenario: only chunks with visible delta text invoke the guardrail
      Given a VK with a stream_chunk guardrail attached
      When the upstream emits a role-only frame, a tool-call delta, and a terminal usage frame
      Then none of these frames invoke the guardrail service
      And the OTel trace records `langwatch.guardrail.stream_chunk.skipped=no_text`
      # ~95% of stream frames carry no visible delta; skipping them keeps stream
      # latency at near-zero overhead.

    @integration @unimplemented
    Scenario: visible delta text triggers the stream_chunk guardrail with a 50ms budget
      Given a VK with a stream_chunk guardrail attached
      When the upstream emits a visible assistant text delta
      Then the guardrail is called with that chunk's text
      And the call is bounded to 50ms per chunk

    @integration @unimplemented
    Scenario: stream_chunk block emits the byte-locked guardrail terminator
      Given the stream_chunk guardrail returns verdict=block with reason "pii_detected"
      When a visible delta chunk is being emitted
      Then the gateway writes exactly:
        """
        event: error
        data: {"error":{"type":"guardrail_blocked","code":"stream_chunk_blocked","message":"pii_detected","param":null}}

        """
      And the stream channel is closed
      And subsequent upstream chunks are discarded
      And `gateway_guardrail_verdicts_total{direction=stream_chunk,verdict=block}` increments

    @integration @unimplemented
    Scenario: stream_chunk timeout falls open (does NOT block the user's stream)
      Given the stream_chunk guardrail exceeds the 50ms budget
      When a visible delta chunk is being emitted
      Then the chunk is emitted to the client unchanged
      And the trace records `langwatch.guardrail.stream_chunk_fail_open=timeout`
      And `gateway_guardrail_verdicts_total{direction=stream_chunk,verdict=fail_open}` increments
      # Failing the user's stream on a slow policy service is worse than
      # occasional pass-through — but the metric surfaces degraded services.

    @integration @unimplemented
    Scenario: stream_chunk upstream error falls open (same policy as timeout)
      Given POST /internal/gateway/guardrail/check returns 500 during a chunk check
      When a visible delta chunk is being emitted
      Then the chunk is emitted to the client unchanged
      And the trace records `langwatch.guardrail.stream_chunk_fail_open=upstream_error`

    @integration @unimplemented
    Scenario: stream_chunk modify verdict is treated as block in v1
      Given the stream_chunk guardrail returns verdict=modify with edited_text
      When a visible delta chunk is being emitted
      Then the gateway emits the terminal guardrail_blocked error frame
      And the edited_text is NOT written to the stream
      # Provider-shape-specific chunk rewriting is deferred to a future iter.
      # "redact on stream" in v1 = block + client-retry.

  Rule: The guardrail form checks on submit

    @integration
    Scenario: Saving an incomplete guardrail names the missing name and evaluator
      Given the new-guardrail form is open and nothing is filled in
      Then the save action is enabled and no error is shown
      When the save action is pressed
      Then "Enter a name." and "Choose an evaluator." are shown
      And the name field is focused
      And nothing is sent
      And once a name is entered the evaluator field is the one focused

    @integration
    Scenario: An edit whose guardrail is no longer available offers no save
      Given the form is opened for a guardrail that is not in the project
      Then it says the guardrail is no longer available
      And no save action is offered
      And Cancel is still offered
