/**
 * The app functions: the one declaration the DDL, the validator, hydration and
 * the schema endpoint read. A name here is global in ClickHouse, so it is a
 * public API from the first deploy. @see specs/lwql/app-functions.feature
 */

import type { LangWatchQLAppFunctionCall } from "@langwatch/analytics-contract";

import {
  LWQL_APP_FUNCTION_KEY_CAPS,
  LWQL_WIDEST_APP_FUNCTION_KEY_CAP,
  LWQL_DEFAULT_BUDGET_TOKENS,
  LWQL_THREAD_KEY_PARAMETER,
  LWQL_TRACE_KEY_PARAMETER,
  type LangWatchQLAppFunctionDefinition,
  type LangWatchQLAppFunctionParameter,
  lwqlThreadExample,
  lwqlTraceExample,
} from "./langwatch-ql-app-function-shapes.rules.ts";
import { LWQL_EVAL_FUNCTION_CATALOG } from "./langwatch-ql-eval-function-catalog.rules.ts";

/**
 * Every extraction function published, gated by the strictest reading of what
 * it contains: `llm_output_messages` needs the input permission too, because
 * choosing which LLM span stands for the trace reads that span's input.
 */
const EXTRACTION_FUNCTIONS: readonly Omit<LangWatchQLAppFunctionDefinition, "kind">[] = [
  {
    name: "conversation",
    description:
      "The whole thread as one markdown transcript that reads like the chat view: the system prompt once, then each turn's user message and reply, with one line naming the tools the turn used. For questions about what was said; `llm_readable_thread` holds what the agent did.",
    parameters: [LWQL_THREAD_KEY_PARAMETER],
    keyKind: "thread",
    reads: "thread-traces",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["input", "output", "tools"],
    example: () =>
      lwqlThreadExample({
        call: "conversation(ConversationId)",
        alias: "transcript",
      }),
  },
  {
    name: "conversation_bounded",
    description:
      "The same transcript under a token budget: every turn is shortened before one is dropped, and a marker names how many turns were dropped from the middle. Pass an empty string for `until_trace_id` to read the whole thread.",
    parameters: [
      LWQL_THREAD_KEY_PARAMETER,
      {
        name: "max_tokens",
        role: "option",
        type: "number",
        description: "Token budget for the rendered transcript, estimated as bytes over four.",
      },
      {
        name: "until_trace_id",
        role: "option",
        type: "string",
        description:
          "Stop at this trace, inclusive, so a judgement reads only what the agent had seen. An empty string reads the whole thread.",
      },
    ],
    keyKind: "thread",
    reads: "thread-traces",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["input", "output", "tools"],
    example: () =>
      lwqlThreadExample({
        call: `conversation_bounded(ConversationId, ${LWQL_DEFAULT_BUDGET_TOKENS}, '')`,
        alias: "transcript",
      }),
  },
  {
    name: "llm_readable_thread",
    description:
      "The thread as the thread evaluators read it: each turn once, with the agent's work between the user message and the reply (model calls with token counts, tool calls with their arguments and results, retrievals), under a token budget. For questions about what the agent did; `conversation` holds what was said.",
    parameters: [
      LWQL_THREAD_KEY_PARAMETER,
      {
        name: "max_tokens",
        role: "option",
        type: "number",
        description: "Token budget for the rendered thread, estimated as bytes over four.",
      },
    ],
    keyKind: "thread",
    reads: "thread-traces",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["input", "output", "tools"],
    example: () =>
      lwqlThreadExample({
        call: `llm_readable_thread(ConversationId, ${LWQL_DEFAULT_BUDGET_TOKENS})`,
        alias: "text",
      }),
  },
  {
    name: "thread_traces",
    description:
      "The thread's trace ids, oldest first. Carries no captured content, so it needs no content permission.",
    parameters: [LWQL_THREAD_KEY_PARAMETER],
    keyKind: "thread",
    reads: "thread-trace-ids",
    returns: "Array(String)",
    encoding: "text",
    gates: [],
    example: () =>
      lwqlThreadExample({
        call: "thread_traces(ConversationId)",
        alias: "trace_ids",
      }),
  },
  {
    name: "first_user_message",
    description:
      "The message that opened the thread: the earliest user text of its oldest trace that has one, falling back to that trace's LLM call input like `conversation` does. Null when no trace holds a user message.",
    parameters: [LWQL_THREAD_KEY_PARAMETER],
    keyKind: "thread",
    reads: "thread-traces",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["input"],
    example: () =>
      lwqlThreadExample({
        call: "first_user_message(ConversationId)",
        alias: "question",
      }),
  },
  {
    name: "llm_readable_trace",
    description:
      "The trace as the online evaluators and the scenario judge read it: a span digest, cut to the token budget by keeping the structure and expanding the spans that failed, then the tool calls, then the model calls, then the slowest.",
    parameters: [
      LWQL_TRACE_KEY_PARAMETER,
      {
        name: "max_tokens",
        role: "option",
        type: "number",
        description: "Token budget for the digest, estimated as bytes over four.",
      },
    ],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["input", "output", "tools"],
    example: () =>
      lwqlTraceExample({
        call: `llm_readable_trace(TraceId, ${LWQL_DEFAULT_BUDGET_TOKENS})`,
        alias: "text",
      }),
  },
  {
    name: "llm_messages",
    description:
      "The chat messages of the trace's chosen LLM call, as JSON `{input, output}` — the same split the trace drawer's two panels show. Falls back to the trace's own captured input and output when no LLM span carries a conversation.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "json",
    gates: ["input", "output", "tools"],
    example: () => lwqlTraceExample({ call: "llm_messages(TraceId)", alias: "messages" }),
  },
  {
    name: "llm_input_messages",
    description:
      "Only the request side of `llm_messages`, as a JSON array: the conversation history the model was given on this turn.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "json",
    gates: ["input", "tools"],
    example: () =>
      lwqlTraceExample({
        call: "llm_input_messages(TraceId)",
        alias: "messages",
      }),
  },
  {
    name: "llm_output_messages",
    description:
      "Only the response side of `llm_messages`, as a JSON array: everything the agent did from the last request onwards, tool calls and results included.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "json",
    gates: ["input", "output", "tools"],
    example: () =>
      lwqlTraceExample({
        call: "llm_output_messages(TraceId)",
        alias: "messages",
      }),
  },
  {
    name: "llm_messages_span",
    description:
      "The chat messages of one named span rather than the trace's chosen one, as JSON `{input, output}`.",
    parameters: [
      LWQL_TRACE_KEY_PARAMETER,
      {
        name: "span_id",
        role: "key",
        type: "string",
        description: "The span id, as `spans.SpanId` reports it.",
      },
    ],
    keyKind: "span",
    returns: "Nullable(String)",
    encoding: "json",
    gates: ["input", "output", "tools"],
    example: () =>
      `SELECT TraceId, SpanId, llm_messages_span(TraceId, SpanId) AS messages\n` +
      `FROM spans\n` +
      `WHERE StartTime >= subtractDays(now(), 1)\n` +
      `ORDER BY StartTime DESC\n` +
      `LIMIT 20`,
  },
  {
    name: "span_output",
    description:
      "The output of the trace's span with this exact name, read at a JSON path: `'$'` is the whole output, `'$.status'` or `'$.items[0].sku'` one field of it. When several spans share the name, the one that started last. Text comes back as it is, any other value as JSON text; a trace with no such span is an unresolved key.",
    parameters: [
      LWQL_TRACE_KEY_PARAMETER,
      {
        name: "span_name",
        role: "option",
        type: "string",
        minLength: 1,
        description: "The span's name, as `spans.SpanName` reports it.",
      },
      {
        name: "json_path",
        role: "option",
        type: "string",
        format: "json-path",
        description:
          "Where in the output to read: `$`, then `.name`, `['name']` and `[index]` steps, at most 256 characters.",
      },
    ],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "text",
    gates: ["output"],
    example: () =>
      lwqlTraceExample({
        call: "span_output(TraceId, 'get_order', '$.status')",
        alias: "order_status",
      }),
  },
  {
    name: "max_tool_repeats",
    description:
      "How many times the trace called one tool with the same input, for its most repeated call: tool spans grouped by name and input, inputs compared as JSON with sorted keys. 0 when the trace called no tool.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(UInt32)",
    encoding: "text",
    gates: ["input", "tools"],
    example: () => lwqlTraceExample({ call: "max_tool_repeats(TraceId)", alias: "repeats" }),
  },
  {
    name: "tool_names",
    description:
      "The names of the tools the trace called, each once, in the order it first called them, joined by a comma and a space: its spans typed tool, by span name. Null when the trace called no tool.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "text",
    gates: [],
    example: () => lwqlTraceExample({ call: "tool_names(TraceId)", alias: "tools" }),
  },
  {
    name: "trace_json",
    description:
      "The whole trace as one JSON object, spans included — the export shape, for post-training data and for reading a trace outside the product.",
    parameters: [LWQL_TRACE_KEY_PARAMETER],
    keyKind: "trace",
    returns: "Nullable(String)",
    encoding: "json",
    gates: ["input", "output", "tools"],
    example: () => lwqlTraceExample({ call: "trace_json(TraceId)", alias: "trace" }),
  },
];

/** The extraction functions, each carrying the kind this whole list shares. */
const LWQL_EXTRACTION_FUNCTION_CATALOG: readonly LangWatchQLAppFunctionDefinition[] =
  EXTRACTION_FUNCTIONS.map((definition) => ({ ...definition, kind: "extraction" as const }));

/**
 * Extraction and eval together: one DDL generator, one validator rule set, one
 * hydration stage, one schema section. Where they differ they differ by
 * `kind`, a fact about the function rather than about which array it came from.
 */
export const LWQL_APP_FUNCTION_CATALOG: readonly LangWatchQLAppFunctionDefinition[] = [
  ...LWQL_EXTRACTION_FUNCTION_CATALOG,
  ...LWQL_EVAL_FUNCTION_CATALOG,
];

/** Every declared name, in catalog order. */
export function lwqlAppFunctionNames(
  functions: readonly LangWatchQLAppFunctionDefinition[] = LWQL_APP_FUNCTION_CATALOG,
): readonly string[] {
  return functions.map((definition) => definition.name);
}

/**
 * The definitions a name matches — one or none, matched case-insensitively.
 * ClickHouse resolves a SQL UDF by its exact name, but refusing `CONVERSATION`
 * as not-an-app-function would send a caller hunting for a name in the schema.
 */
export function findLangWatchQLAppFunctions(
  name: string,
  functions: readonly LangWatchQLAppFunctionDefinition[] = LWQL_APP_FUNCTION_CATALOG,
): readonly LangWatchQLAppFunctionDefinition[] {
  const wanted = name.trim().toLowerCase();
  return functions.filter((definition) => definition.name === wanted);
}

/** Whether this name is an app function in any spelling. */
export function isLangWatchQLAppFunction(
  name: string,
  functions: readonly LangWatchQLAppFunctionDefinition[] = LWQL_APP_FUNCTION_CATALOG,
): boolean {
  return findLangWatchQLAppFunctions(name, functions).length > 0;
}

/** The key parameters, in order. Never empty. */
export function lwqlAppFunctionKeyParameters(
  definition: LangWatchQLAppFunctionDefinition,
): readonly LangWatchQLAppFunctionParameter[] {
  return definition.parameters.filter((parameter) => parameter.role === "key");
}

/** Whether the function's value is a number, which an eval function cannot judge. */
export function isNumberValuedAppFunction(definition: LangWatchQLAppFunctionDefinition): boolean {
  return /^(?:Nullable\()?(?:U?Int\d+|Float\d+)\)?$/.test(definition.returns);
}

/** How many distinct keys of this function's kind one execution may hydrate. */
export function lwqlAppFunctionCap(definition: LangWatchQLAppFunctionDefinition): number {
  return LWQL_APP_FUNCTION_KEY_CAPS[definition.keyKind];
}

/** `conversation_bounded(thread_key, max_tokens, until_trace_id)`. */
export function lwqlAppFunctionSignature(definition: LangWatchQLAppFunctionDefinition): string {
  const parameters = definition.parameters.map((parameter) => parameter.name).join(", ");
  return `${definition.name}(${parameters})`;
}

/**
 * The keys one execution of these calls may hydrate: every call's cap holds at
 * once, so the lowest wins. A plan naming no catalogued function is bound only
 * by the widest published cap, which is what a caller sizing a page reads.
 */
export function lwqlHydrationKeyCap(
  calls: readonly LangWatchQLAppFunctionCall[],
  functions: readonly LangWatchQLAppFunctionDefinition[] = LWQL_APP_FUNCTION_CATALOG,
): number {
  const caps = calls
    .flatMap((call) => [call.function, call.source?.function])
    .filter((name): name is string => typeof name === "string")
    .flatMap((name) => findLangWatchQLAppFunctions(name, functions).map(lwqlAppFunctionCap));

  return caps.length === 0 ? LWQL_WIDEST_APP_FUNCTION_KEY_CAP : Math.min(...caps);
}
