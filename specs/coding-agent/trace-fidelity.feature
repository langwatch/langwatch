Feature: Coding Agent Trace Fidelity (Path B direct OTLP)

  Coding assistants (claude, cowork, codex, gemini, opencode, copilot) export
  OpenTelemetry straight to LangWatch on the direct-OTLP "Path B". This feature captures the
  fidelity guarantees for what lands on the trace: token accuracy, reasoning
  signals, tool calls, and how the bundled cost classification is surfaced.

  Background:
    Given the trace processing pipeline is running

  # --- Codex token accuracy -------------------------------------------------

  @unit
  Scenario: Codex turn tokens are counted once when two spans report the same usage
    Given a codex Path B turn where the turn rollup span and its response span both report the same token usage
    When the trace summary is computed
    Then the trace's input and output token totals count that usage once, not twice
    And the per-span detail still shows the usage on each span

  @unit
  Scenario: Codex exec turn tokens are counted once when the rollup repeats the response spans' usage
    Given a codex exec turn whose turn rollup span repeats the usage its response spans already report per call
    When the spans are canonicalised
    Then the rollup defers and the response spans are what the trace totals count

  @unit
  Scenario: Codex reasoning output tokens are captured
    Given a codex Path B turn span reporting reasoning output tokens
    When the span is canonicalised
    Then the span carries the reasoning tokens under the canonical usage key
    And the trace summary reasoning token total includes them

  @unit
  Scenario: A codex turn's cached input is priced once, not twice
    Given a codex turn span whose reported input includes its cached tokens
    When the span is canonicalised
    Then the span's input tokens are the part that was not cached
    And the cached tokens stay on their own keys, at their own rates
    # Codex reports the whole input, cache included. Lifting that straight
    # across charged the cached tokens at the full input rate and again at
    # the cache rate, which priced such a turn about four times over.

  @unit
  Scenario: A codex response span's cached input is priced once, not twice
    Given a codex response span whose gen_ai.usage.input_tokens includes its cached tokens
    And a codex turn span that reports the same whole input on its gen_ai usage keys
    When the spans are canonicalised with every other canonicaliser
    Then each span's input tokens are the part that was not cached

  # --- Which conversation a codex turn belongs to ---------------------------

  # A codex turn span names two ids: the session it belongs to, and the turn
  # itself. Filing the trace under the turn gave every turn a conversation of
  # its own, so a session's turns never grouped and the session, which is keyed
  # by the session id, resolved none of its own traces. A reader opening such a
  # session was told nothing had been stored, while the traces were there under
  # ids nothing looked up.

  @unit
  Scenario: A codex turn is filed under its session, not under itself
    Given a codex turn span that names both its session and the turn
    When the span is canonicalised
    Then the trace belongs to the session's conversation
    And a turn span that names no session keeps the turn's own id

  # The turn span is not the only carrier: every codex log record names the
  # session too. The session fold keys a turn off that record, so a turn whose
  # turn span never landed still moved the session row's last update, while
  # its trace, filed under no conversation, was invisible to the replay and
  # the conversation strip. Opening the session showed the previous turn.

  @unit
  Scenario: A codex turn is filed under its session by its log records alone
    Given a codex log record that names its conversation
    When the record is canonicalised
    Then the trace belongs to the session's conversation
    And a codex log record that names no conversation files the trace nowhere

  # --- Which conversation a Claude Code turn belongs to ---------------------

  # A Claude Code subagent's spans name the subagent's own id as their
  # conversation, not the session's. The trace keeps the first conversation a
  # span names, and a subagent's spans often reach LangWatch before the turn's
  # own spans do, so the turn was filed under the subagent: the session's
  # threads split and the turn showed a thread id no session had. The turn's
  # user_prompt record names the session, whichever spans came first.

  @unit
  Scenario: A Claude Code turn is filed under its session by its prompt record
    Given a Claude Code user_prompt record that names its session
    When the record is canonicalised
    Then the trace belongs to the session's conversation
    And a user_prompt record that names no session files the trace nowhere

  @unit
  Scenario: A Claude Code turn whose subagent span lands first stays in its session
    Given a Claude Code turn whose subagent span reaches the trace before anything else
    When the turn's user_prompt record is folded after that span
    Then the trace's conversation is the session, not the subagent
    And a subagent span folded after the record leaves the session in place

  # --- Reasoning effort (the request setting, not the token count) -----------

  @unit
  Scenario: Codex reasoning effort is canonicalised from the turn span
    Given a codex Path B turn span reporting a reasoning effort setting
    When the span is canonicalised
    Then the span carries the reasoning effort under the canonical request key

  @unit
  Scenario: Codex reasoning effort is canonicalised from the response span when no turn rollup exists
    Given a codex exec session whose response span reports a reasoning effort setting and no turn rollup span exists
    When the span is canonicalised
    Then the span carries the reasoning effort under the canonical request key

  @unit
  Scenario: Claude Code reasoning effort is lifted from the model call log event
    Given a claude code api_request log event reporting an effort setting for a conversation turn
    When the log record's canonical attributes are lifted
    Then the trace summary attributes carry the reasoning effort

  @unit
  Scenario: Reasoning effort is lifted onto the trace summary
    Given a trace whose model call span carries a reasoning effort setting
    When the trace summary is computed
    Then the trace summary attributes carry the reasoning effort
    And the drawer header reads it from the trace summary to show next to the model

  # --- Anthropic prompt-cache TTL split (5m vs 1h) ---------------------------
  # Anthropic reports cache writes split by TTL (ephemeral_5m_input_tokens vs
  # ephemeral_1h_input_tokens) inside the response body usage. The split is
  # what tells a reader WHICH cache claude is paying for: a 1h write bills at
  # 2x base input while a 5m write bills at 1.25x.

  @unit
  Scenario: Claude Code cache TTL split is lifted from the response body log event
    Given a claude code api_response_body log event whose usage reports 5m and 1h cache creation tokens
    When the log record's canonical attributes are lifted
    Then the per-call 5m and 1h cache creation token counts are lifted

  @unit
  Scenario: Cache TTL split sums accumulate across a session's model calls
    Given a trace with two model call log events each reporting 1h cache creation tokens
    When the trace summary is computed
    Then the trace summary attributes carry the summed 1h cache creation tokens
    And the token breakdown popover shows the 5m and 1h cache write rows

  # --- Codex cache writes -----------------------------------------------------

  @unit
  Scenario: Codex cache write tokens are canonicalised from the turn span
    Given a codex Path B turn span reporting cache write input tokens
    When the span is canonicalised
    Then the span carries the cache write count under the canonical cache creation key

  # --- Claude request body salvage (system prompt + tools) --------------------
  # Claude truncates api_request_body at ~60KB inline, cutting the JSON
  # mid-string. The system prompt and the tool definitions sit AFTER the
  # rolling message history in Anthropic's request layout, so they are exactly
  # what the cut destroys. A salvage parse recovers every complete leading
  # message, the system text (whole or partial), and the tool names, instead
  # of throwing the whole body away and falling back to the bare user prompt.

  @unit
  Scenario: A truncated request body still yields its leading messages
    Given a claude code api_request_body cut mid-way through its message history
    When the span input is built from the request body
    Then every complete message before the cut is in the span input
    And the input notes that the body was truncated

  @unit
  Scenario: A truncated request body still yields the system prompt when the cut lands inside it
    Given a claude code api_request_body cut mid-way through the system prompt text
    When the span input is built from the request body
    Then the span input carries a system message with the recovered text marked as truncated

  @unit
  Scenario: A cut through an emoji leaves no half character in the recovered text
    Given a claude code api_request_body cut between the two halves of an emoji in the system prompt
    When the span input is built from the request body
    Then the recovered text ends before that emoji
    And every whole emoji before the cut is kept

  @unit
  Scenario: Tool definitions are surfaced from the request body
    Given a claude code api_request_body carrying a tools array
    When the span input is built from the request body
    Then the span input carries the tool names so MCP and built-in tools are visible

  # Claude Code sends a tool's answer back as tool_result blocks in a user
  # turn. The person typed none of that text.

  @unit
  Scenario: A user turn holding only tool results reads as the tools answering
    Given a claude code api_request_body whose last user turn holds only tool_result blocks
    When the span input is built from the request body
    Then that turn is a tool message that keeps the results' text
    And a user turn mixing typed text with tool results stays a user message
    And a truncated request body reads its tool-result turns the same way

  @unit
  Scenario: A user turn mixing typed text with tool results reads as one message
    Given a claude code api_request_body whose user turn holds typed text and tool_result blocks
    When a viewer who may see tool calls, or a project with no rule on them, reads the span input
    Then the turn is one user message with the full text of its blocks in order
    And nothing in the answer says which part of the text is a tool result

  @unit
  Scenario: Tool results in a mixed user turn are hidden and the typed text is not
    Given a claude code api_request_body whose user turn holds typed text and tool_result blocks
    When a viewer who may not see tool calls reads the span input
    Then the results read the placeholder in tool messages of their own
    And the typed text is still visible in user messages, in order
    And a truncated request body hides the results of its mixed turns the same way

  @unit
  Scenario: Only the read itself says which part of a mixed turn is a tool result
    Given a viewer who may not see tool calls
    When a request body or a stored span input claims a tool result's text is the user's
    Then the claim is ignored and the result stays hidden
    And a mixed turn read without that knowledge is hidden whole

  @unit
  Scenario: A tool-result turn is never shown as the user's prompt
    Given a model call whose input ends with a tool message holding a script's result
    And the session sent no user_prompt log record
    When the transcript is derived from the session's spans and logs
    Then no prompt line is made from the tool message

  @unit
  Scenario: Identical system prompts across a session's calls are shown once
    Given two model calls in one trace whose request bodies carry the same system prompt
    When the trace's spans are enriched from the logs
    Then the first call carries the full system text
    And later calls reference it instead of repeating it

  @unit
  Scenario: A repeated system message holding tool results keeps them hidden
    Given two model calls whose request bodies carry the same system message with tool_result blocks
    When a viewer who may see tool calls, or a project with no rule on them, reads the span inputs
    Then the first call carries the full text and the later call references it
    And a viewer who may not see tool calls reads the results as the placeholder in both calls
    And truncated request bodies read the same way

  # --- Opencode tool calls --------------------------------------------------

  @unit
  Scenario: Opencode tool-call spans capture the tool name, arguments, and result
    Given an opencode Path B tool-call span reporting a tool name, arguments, and result
    When the span is canonicalised
    Then the span carries the tool name under the canonical tool name key
    And the tool arguments are captured as the span input
    And the tool result is captured as the span output

  # --- Bundled cost classification marker -----------------------------------

  @unit
  Scenario: The internal non-billable cost marker is hidden from the trace resources view
    Given a trace whose spans carry the internal non-billable cost resource marker
    When the trace resource attributes are read for the drawer
    Then the non-billable cost marker is not present in the returned resource attributes

  @unit
  Scenario: The bundled cost split is preserved when the non-billable marker is hidden
    Given a bundled coding-agent span priced from the model pricing tables
    When the trace summary is computed
    Then the bundled portion of the cost is recorded as non-billed cost

  # --- Span noise filter (codex/opencode only) ------------------------------
  # codex and opencode export their whole internal call graph (DB, file, auth,
  # websocket, session-init), drowning the AI spans and fragmenting a session
  # into hundreds of traces. We keep only the AI-semantic spans for those two
  # KNOWN tools and never touch any other OTLP.

  @unit
  Scenario: Codex infrastructure spans are filtered out at ingestion
    Given a codex Path B infrastructure span (session init, websocket, plugin list)
    When the span is ingested
    Then the span is filtered out and not stored

  @unit
  Scenario: The codex turn span survives the noise filter
    Given a codex Path B session_task.turn span
    When the span is ingested
    Then the span is kept

  @unit
  Scenario: Codex exec sessions get the same noise filter as the TUI
    Given a codex exec Path B infrastructure span (auth, rollout persistence, plugin list) under the codex_exec scope
    When the span is ingested
    Then the span is filtered out and not stored

  # Newer codex releases report their spans under the app-server's scope name
  # instead of the originator's. Same emitter, same span names and attributes,
  # so the same filter applies.

  @unit
  Scenario: Codex app-server sessions get the same noise filter as the TUI
    Given a codex Path B infrastructure span (auth, rollout persistence, file read) under the codex-app-server scope
    When the span is ingested
    Then the span is filtered out and not stored
    And a session_task.turn span or a gen_ai usage span under the same scope is kept

  @unit
  Scenario: A codex app-server turn carries its model and tokens
    Given a codex session_task.turn span under the codex-app-server scope carrying model and codex.turn.token_usage
    When the span is canonicalised
    Then the model and token counts are lifted onto gen_ai attributes
    And the turn's handle_responses span is flagged so its usage is not counted twice

  @unit
  Scenario: Codex tool spans are filtered so a tool call never mints its own trace
    Given a codex Path B tool span whose parent span lives in another trace
    When the span is ingested
    Then the span is filtered out and not stored
    And the tool call is still shown in the terminal view from its tool_result log

  # --- Codex helper threads -------------------------------------------------
  # Codex 0.154's TUI starts the thread title generator and the recap as
  # hidden ephemeral threads through its in-process app-server. The request
  # spans that start and drive them carry request ids minted by its temporary
  # structured request helper (`temporary-structured-<uuid>` on thread/start,
  # `temporary-structured-turn-<uuid>` on turn/start). The request span names
  # no thread, but its app_server.serialized_request_queue child does, and the
  # two end together, so they arrive in one export batch. Ingestion reads the
  # helper's thread id off the child, stamps it on the request span, and keeps
  # that one app-server span; the helper's turn span and log events, exported
  # in other batches, need no stamp because the session fold absorbs facts in
  # any order.

  @unit
  Scenario: A codex temporary structured request names its helper thread
    Given one export batch holding a codex turn/start span whose request id says temporary structured
    And the app_server.serialized_request_queue child that names the thread it queued on
    When the batch is read for helper threads
    Then the request span is mapped to that thread id
    And a request span whose child is not in the batch is mapped to nothing

  @unit
  Scenario: A codex helper request and its queue child split across scope entries still join
    Given one export request whose codex turn/start span and its queue child sit under different scope entries
    When the request is read for helper threads
    Then the request span is mapped to the thread id the child names
    And a request span under a scope that is not codex is mapped to nothing

  @unit
  Scenario: The codex helper request span is stored with its thread id
    Given a codex helper thread's request span and its queue child in one batch
    When the batch is ingested
    Then the request span is stored carrying the helper's thread id
    And the queue child is filtered out
    And the helper's turn span, ingested in a later batch, is stored as it came

  @unit
  Scenario: A codex app-server helper request is stored with its thread id
    Given a codex helper thread's request span and its queue child exported under the app-server scope
    When the batch is ingested
    Then the request span is stored carrying the helper's thread id and marks its session auxiliary
    And the user's own request span under that scope is filtered out

  @unit
  Scenario: A codex turn of the user's own is not marked
    Given a codex turn/start span whose request id is the client's own counter
    When the turn's spans are ingested
    Then the request span is filtered out
    And the turn span is stored without a thread id stamp

  @unit
  Scenario: Opencode infrastructure spans are filtered out at ingestion
    Given an opencode Path B infrastructure span (sql, config, filesystem, auth)
    When the span is ingested
    Then the span is filtered out and not stored

  @unit
  Scenario: Opencode AI SDK spans survive the noise filter
    Given an opencode Path B ai.* span (ai.streamText, ai.toolCall)
    When the span is ingested
    Then the span is kept

  @unit
  Scenario: Spans from other instrumentation scopes are never filtered
    Given a span from any scope other than codex's (codex_cli_rs, codex_exec, codex-app-server) or opencode
    When the span is ingested
    Then the span is kept regardless of its name or attributes

  # --- Context size (how full the window already was) ------------------------
  # A coding-agent turn re-sends its whole conversation on every model call, so
  # the trace's summed cache reads run into the millions while the number a
  # reader means by "how big is my context" is a single call's worth. The two
  # are different questions and the trace carries both.

  @unit
  Scenario: The context a trace started from is lifted onto the trace summary
    Given a trace whose first model call already carried cached and freshly written input
    When the trace summary is computed
    Then the trace summary attributes carry that call's context size
    And the value is that one call's context, not the sum across the trace's calls

  @unit
  Scenario: A later-arriving earlier call wins the context size
    Given a trace whose model call spans arrive out of order
    When the trace summary is computed
    Then the context size comes from the earliest-starting model call

  @unit
  Scenario: A trace whose calls report no cache carries no context size
    Given a trace whose model calls report no cached or written input
    When the trace summary is computed
    Then the trace summary attributes carry no context size

  @unit
  Scenario: Context size is shown in the trace list next to tokens
    Given a trace list row whose trace reported a context size
    When the Context Size column renders
    Then it shows that trace's starting context, and explains it is not a sum
