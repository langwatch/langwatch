Feature: LangWatchQL app functions for online evaluation variables

  As an online evaluation reading one value out of a trace or a conversation
  I want span_output, first_user_message, max_tool_repeats and tool_names in my statement's SELECT
  So that the judge reads a tool's result, the opening message, a loop count or the tools called

  ADR-248. These are extraction functions on the ADR-136 machinery: an identity UDF in
  ClickHouse, a value computed by the hydration stage, projection-only with an alias, options
  written as literals. Everything specs/lwql/app-functions.feature says of an app function holds.

  Background:
    Given a project whose credential holds analytics:view
    And the caller holds the captured-input and captured-output permissions

  # ---------------------------------------------------------------------------
  # span_output(trace_id, span_name, json_path)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: span_output reads the output of the named span at a JSON path
    Given a trace whose "get_order" span returned {"status": "shipped", "items": [{"sku": "A1"}]}
    When span_output(TraceId, 'get_order', '$.items[0].sku') AS sku is hydrated
    Then the column holds "A1"
    And span_output(TraceId, 'get_order', '$.items') holds the JSON text of the list

  @unit
  Scenario: The root path reads the whole output, and a text output comes back as it is
    Given a trace whose "summarise" span returned the text "All good"
    When span_output(TraceId, 'summarise', '$') AS summary is hydrated
    Then the column holds "All good"

  @unit
  Scenario: A text output is read as JSON only below the root
    Given a trace whose "lookup" span returned the text '{"date": "2026-12-01"}'
    When span_output(TraceId, 'lookup', '$.date') AS date is hydrated
    Then the column holds "2026-12-01"

  @unit
  Scenario: A trace that ran the span twice reads the call that started last
    Given a trace that called "get_order" twice, the second call returning status "refunded"
    When span_output(TraceId, 'get_order', '$.status') AS status is hydrated
    Then the column holds "refunded"

  @unit
  Scenario: A trace with no span of that name is an unresolved key
    Given a trace with no span named "get_order"
    When span_output(TraceId, 'get_order', '$') AS order is hydrated
    Then the column is null for that row
    And the result carries APP_FUNCTION_UNRESOLVED_KEYS naming span_output

  @unit
  Scenario: A path that names nothing in the output is null but resolved
    Given a trace whose "get_order" span returned {"status": "shipped"}
    When span_output(TraceId, 'get_order', '$.date') AS date is hydrated
    Then the column is null for that row
    And no unresolved-keys diagnostic is reported for it

  @unit
  Scenario: A span that exists but has no output is null but resolved
    Given a trace whose "get_order" span recorded no output
    When span_output(TraceId, 'get_order', '$.status') AS status is hydrated
    Then the column is null for that row
    And no unresolved-keys diagnostic is reported for it

  @unit
  Scenario: Bracket keys, escaped quotes and indexes read the field they name
    Given an output {"order id": {"it's": "A1"}, "items": ["a", "b"]}
    Then the path $['order id']['it\'s'] reads "A1" and $.items[1] reads "b"
    And an index on an object, a key on an array or a key on text reads nothing
    And __proto__ reads only a key the JSON itself holds

  @unit
  Scenario: An output that is not JSON reads as null below the root
    Given a trace whose "get_order" span returned the text "not json at all"
    When span_output(TraceId, 'get_order', '$.status') AS status is hydrated
    Then the column is null for that row

  @unit
  Scenario Outline: A JSON path the function cannot read is refused before the query runs
    Given a statement projecting span_output(TraceId, 'get_order', <path>) AS x
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT naming json_path

    Examples:
      | path          |
      | 'status'      |
      | '$..status'   |
      | '$.'          |
      | '$[x]'        |
      | ''            |
      | PathColumn    |

  @unit
  Scenario: A JSON path longer than 256 characters is refused
    Given a statement projecting span_output(TraceId, 'get_order', <a path of 262 characters>) AS x
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT

  @unit
  Scenario: A span name that is empty is refused
    Given a statement projecting span_output(TraceId, '', '$') AS x
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT naming span_name

  @unit
  Scenario: span_output without a path is refused with the spelling that reads the whole output
    Given a statement projecting span_output(TraceId, 'get_order') AS x
    When the statement is validated
    Then it is refused with APP_FUNCTION_ARGUMENT
    And the message says to pass '$' to read the whole output

  @unit
  Scenario: A span output larger than the per-value ceiling is cut and reported
    Given a trace whose "get_order" span returned a text larger than the per-value ceiling
    When span_output(TraceId, 'get_order', '$') AS order is hydrated
    Then the value is cut to the ceiling
    And the result carries APP_FUNCTION_VALUE_TRUNCATED naming span_output

  @unit
  Scenario: span_output needs only the captured output permission
    Given a caller without the captured-output permission
    When a statement projecting span_output(TraceId, 'get_order', '$') AS x is validated
    Then it is refused with APP_FUNCTION_GATED
    And a caller with only the captured-output permission is accepted

  @unit
  Scenario: span_output of a tool span reads the placeholder for a caller who cannot see tool calls
    Given a trace whose "get_order" tool span returned an order
    And a caller with the captured-output permission who may not see tool calls
    When span_output(TraceId, 'get_order', '$') AS order is hydrated
    Then the column holds the redaction placeholder and none of the order
    And a path below the root reads null
    And a caller who may see tool calls reads the order

  @unit
  Scenario: A key naming another tenant's trace hydrates to nothing
    Given a trace id that belongs to another project
    When span_output over that id is hydrated for this project
    Then the trace read asks only this project, with the caller's own protections
    And the column is null and counted as unresolved

  @integration
  Scenario: span_output runs verbatim under the row policy and reads only the calling tenant's rows
    Given the app functions provisioned on a real server holding two tenants
    When tenant A projects span_output(TraceId, 'get_order', '$.status') AS status
    Then every returned row belongs to tenant A
    And the column carries each row's trace id for the application to replace

  # ---------------------------------------------------------------------------
  # first_user_message(thread_key)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: first_user_message reads the message that opened the conversation
    Given a conversation of two traces whose user messages were "Where is my order?" and "Thanks"
    When first_user_message(ConversationId) AS question is hydrated
    Then the column holds "Where is my order?"

  @unit
  Scenario: The earliest user message of the first trace wins over later ones in its history
    Given a first trace whose input holds two user messages, "Hi" then "Cancel my plan"
    When first_user_message(ConversationId) AS question is hydrated
    Then the column holds "Hi"

  @unit
  Scenario: A trace with no captured input falls back to its LLM span's input messages
    Given a conversation whose first trace has no captured input
    And its LLM span was asked "Where is my order?" by the user
    When first_user_message(ConversationId) AS question is hydrated
    Then the column holds "Where is my order?"

  @unit
  Scenario: An oldest trace whose input is an empty message list is skipped
    Given a conversation whose oldest trace's input is [] and whose next trace asked "Where is my order?"
    When first_user_message(ConversationId) AS question is hydrated
    Then the column holds "Where is my order?"

  @unit
  Scenario: A conversation cut at the per-thread ceiling with no user text is unresolved
    Given a conversation longer than the per-thread trace ceiling
    And none of the traces kept by the read holds user text
    When first_user_message(ConversationId) AS question is hydrated
    Then the column is null for that row
    And the result carries APP_FUNCTION_UNRESOLVED_KEYS naming first_user_message

  @unit
  Scenario: A conversation with no user text anywhere is null
    Given a conversation whose traces carry no user message
    When first_user_message(ConversationId) AS question is hydrated
    Then the column is null for that row

  @unit
  Scenario: first_user_message needs only the captured input permission
    Given a caller with the captured-input permission and without the captured-output permission
    When a statement projecting first_user_message(ConversationId) AS q is validated
    Then it is accepted

  # ---------------------------------------------------------------------------
  # max_tool_repeats(trace_id)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: max_tool_repeats counts the biggest group of tool calls with the same name and input
    Given a trace that called search with {"q": "refund"} three times, search with {"q": "order"} once and get_order once
    When max_tool_repeats(TraceId) AS repeats is hydrated
    Then the column holds 3

  @unit
  Scenario: Inputs that differ only in key order are the same input
    Given a trace that called search with {"q": "a", "page": 1} and with {"page": 1, "q": "a"}
    When max_tool_repeats(TraceId) AS repeats is hydrated
    Then the column holds 2

  @unit
  Scenario: A trace that called no tool counts zero
    Given a trace with model calls and no tool span
    When max_tool_repeats(TraceId) AS repeats is hydrated
    Then the column holds 0

  # ---------------------------------------------------------------------------
  # tool_names(trace_id)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: tool_names lists each tool a trace called once, in the order it first called it
    Given a trace that called lookup_order, then issue_refund, then lookup_order again, between model calls
    When tool_names(TraceId) AS tools is hydrated
    Then the column holds "lookup_order, issue_refund"

  @unit
  Scenario: A trace that called no tool has no tool names
    Given a trace with model calls and no tool span
    When tool_names(TraceId) AS tools is hydrated
    Then the column holds null

  @unit
  Scenario: tool_names reads no captured content and needs no capture permission
    Given a caller without the captured-input and captured-output permissions
    When a statement projecting tool_names(TraceId) AS tools is validated
    Then it is accepted

  @unit
  Scenario: max_tool_repeats needs the captured input permission
    Given a caller without the captured-input permission
    When a statement projecting max_tool_repeats(TraceId) AS repeats is validated
    Then it is refused with APP_FUNCTION_GATED

  @unit
  Scenario: max_tool_repeats needs the tool calls permission
    Given a caller with the captured-input permission who may not see tool calls
    When a statement projecting max_tool_repeats(TraceId) AS repeats is validated
    Then it is refused with APP_FUNCTION_GATED, since hidden arguments would all count as one call
    And a caller with both permissions is accepted

  @unit
  Scenario: A number-valued function is refused as the text of an eval function
    Given a statement projecting eval(max_tool_repeats(TraceId), 'The agent looped') AS looped
    When the statement is validated with Instant Evals on
    Then it is refused with APP_FUNCTION_POSITION
    And the message says max_tool_repeats returns a number, which an eval function cannot judge
