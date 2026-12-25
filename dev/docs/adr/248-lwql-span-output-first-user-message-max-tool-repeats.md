# ADR-248: Three app functions for online evaluation variables: span_output, first_user_message, max_tool_repeats

**Date:** 2026-12-13

**Status:** Proposed

**Builds on:** [ADR-136](136-lwql-app-functions-identity-udfs.md) (an app function is an
identity UDF in ClickHouse plus a hydration stage in the application),
[ADR-235](235-online-evaluation-query.md) (an online evaluation is one LangWatchQL statement, its
aliased selections are the judge's variables), [ADR-246](246-online-evaluation-microbatch.md) (a
variable the arriving trace cannot fill runs on the one-minute micro-batch).

**Behavioural contract:**
[specs/lwql/online-evaluation-functions.feature](../../../specs/lwql/online-evaluation-functions.feature).

> One line: `span_output(trace_id, span_name, json_path)`, `first_user_message(thread_key)` and
> `max_tool_repeats(trace_id)` are new extraction functions on the ADR-136 machinery, with no new
> ClickHouse work and no new read path. Online evaluations select them as variables; the editor
> offers "Span output" where the micro-batch runs.

## Context

The online evaluation editor and its templates name three variables no function provides: the
output of one named tool span (an order a refund check should agree with), the message that opened
a conversation (what a batch evaluation groups by), and how often the agent called one tool with
the same input (the agent loop check of the Deterministic engine). All three are values over a
trace's spans that the application computes, which is what ADR-136 app functions are for. Neither
a column nor a WHERE helper fits: a column would put span content in `trace_summaries`, and ADR-084
forbids rewriting a statement.

## Decision

### 1. `span_output(trace_id, span_name, json_path)`

- The key is the trace id; the span name and the path are literal options, like every other
  option (ADR-136 §2). The cap is the trace cap, 1,000 distinct traces per execution.
- The span is the one named exactly `span_name`. When the trace holds several, the one that started
  last wins: a variable reads what the agent saw last, which is what a check against the reply needs.
- A SQL UDF has a fixed arity, so the path is never optional. `'$'` reads the whole output. The
  validator accepts `$` followed by `.name`, `['name']` and `[index]` segments, at most 256
  characters, and refuses anything else with `APP_FUNCTION_ARGUMENT` before the query runs. A
  wrong arity names `'$'` as the way to read the whole output.
- A string at the path comes back as it is; any other value comes back as its JSON text. A text
  output is parsed as JSON only when the path goes below `$`.
- A trace with no span of that name is an unresolved key: the cell is null and the result carries
  `APP_FUNCTION_UNRESOLVED_KEYS`, as `llm_messages_span` does for a missing span id. A span that
  exists but has no output, or a path that names nothing in it, is a null cell that resolved.
- It needs the captured output permission only.

### 2. `first_user_message(thread_key)`

- The key is the conversation id; the cap is the thread cap, 200 distinct conversations.
- The value is the first non-empty user text of the conversation: traces oldest first, and inside
  the first trace that has one, the earliest user message of its input. A trace with no captured
  input falls back to its chosen LLM span's input messages, the same fallback the `conversation`
  transcript uses (ADR-136 §7), so the two never disagree about what the user said.
- It needs the captured input permission only.

### 3. `max_tool_repeats(trace_id)`

- The value is a count: the size of the largest group of tool spans that share a name and the same
  input, compared as canonical JSON (object keys sorted). 0 when the trace called no tool.
- It returns `Nullable(UInt32)`, the first app function whose value is a number. An eval function
  judges text, so a number-valued extraction inside one is refused with `APP_FUNCTION_POSITION`.
- It needs the captured input and tool calls permissions, though the value carries no content: a
  caller who cannot see tool inputs reads them redacted, every input then compares equal, and the
  count would be wrong without saying so.

### 4. Cost, tenancy and ceilings

Nothing new. Each name is an identity UDF, so ClickHouse prunes and charges exactly as for the bare
key column, and `assertLangWatchQLWithinBounds` bounds an execution the same way. Hydration reads
through the same tenant-scoped trace read with the caller's protections (ADR-136 §6), so a key
naming another tenant's trace finds nothing. A value past the 4 MB per-value ceiling is cut and
reported with `APP_FUNCTION_VALUE_TRUNCATED`.

### 5. The editor

The Variables tab and the Plain words sentence offer "Span output" (a span name and a path, `$` by
default) when the editor flag is on. These functions are never read from the arriving trace,
so a statement selecting one runs on the micro-batch (ADR-246); offering it where the micro-batch is
off would add a variable that judges nothing. `first_user_message` and `max_tool_repeats` are not
in the menu: they serve the batch level and the Deterministic engine, which write them from their
templates, and the Query tab accepts them like any other function.

## Consequences

- Three more names are a public API of every LangWatch ClickHouse server (ADR-136 §3), provisioned
  by the same reconciliation, so a server that already owns one reports a conflict.
- `span_output` reads a span's output as stored. An output cut at ingest is not valid JSON, so a path
  below `$` on it answers null.
- A trace-level statement that selects one of these always runs on the micro-batch, a minute after
  the trace settles, never on the arriving trace.
- The functions read through the existing trace reads and inherit their caps. A trace past the
  reader's per-trace span cap keeps its earliest spans, so `span_output` and `max_tool_repeats` see
  only those. A conversation past the per-thread trace ceiling keeps its oldest traces, which is
  where `first_user_message` looks first. When none of those traces holds user text, the
  conversation is an unresolved key rather than a null.
