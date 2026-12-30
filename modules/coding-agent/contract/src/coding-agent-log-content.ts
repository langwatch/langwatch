import { isCodingAgentRecord, normalizeEventName } from "./telemetry/coding-agent-normalization.ts";

// Mapping of log attributes to content categories, shared between read-path
// enrichment and API redaction to prevent policy bypass; keyed on canonical
// event names (normalized) and per-key because different fields have different
// privacy categories.

/**
 * The category a content key is gated behind. `tool_input`/`tool_output` are a tool
 * call's arguments and result: their own side plus tool calls, as on spans. `both`
 * needs input and output; `all` needs tool calls too and is the fail-closed catch-all.
 */
export type LogContentCategory = "input" | "output" | "tool_input" | "tool_output" | "both" | "all";

/** The policy categories a content key follows; each must be open to read it. */
export const LOG_CONTENT_GATES: Readonly<
  Record<LogContentCategory, readonly ("input" | "output" | "tools")[]>
> = {
  input: ["input"],
  output: ["output"],
  tool_input: ["input", "tools"],
  tool_output: ["output", "tools"],
  both: ["input", "output"],
  all: ["input", "output", "tools"],
};

/** One content-bearing attribute and the visibility it follows. */
export interface LogContentKey {
  key: string;
  category: LogContentCategory;
}

/**
 * The trailing fallback: an emitter with no per-event key convention puts the
 * record's content in `body`. Its category comes from the event.
 */
const BODY_ATTR = "body";

/**
 * Free text an agent writes ABOUT the session (an error). It routinely quotes
 * prompt and reply together, so it survives only for a viewer allowed BOTH,
 * like evaluator `details`.
 */
const SESSION_FREE_TEXT: LogContentCategory = "both";

/** Free text that can also quote a tool run (a tool's body, a sub-agent's task, a commit). */
const TOOL_FREE_TEXT: LogContentCategory = "all";

/**
 * Content keys per canonical event, in the order a reader probes them (`body`
 * always trailing). Events absent here fall back to
 * {@link UNKNOWN_EVENT_CONTENT_KEYS}.
 */
const CONTENT_KEYS_BY_EVENT: Readonly<Record<string, readonly LogContentKey[]>> = {
  // The user's own words. claude/codex/gemini all spell it `prompt`; claude
  // repeats it as `prompt_text`.
  user_prompt: [
    { key: "prompt", category: "input" },
    { key: "prompt_text", category: "input" },
    { key: BODY_ATTR, category: "input" },
  ],
  // The assistant's reply, as claude's dedicated event.
  assistant_response: [
    { key: "response", category: "output" },
    { key: BODY_ATTR, category: "output" },
  ],
  // The request side of a model call: claude's `api_request_body` carries the
  // raw Messages JSON, the bare `api_request` is its cost anchor and normally
  // carries no body at all. gemini puts the request on `request_text`.
  api_request: [
    { key: "request_text", category: "input" },
    { key: BODY_ATTR, category: "input" },
  ],
  // The response side. gemini puts the reply on `response_text`; claude's
  // `api_response_body` aliases here and carries the raw payload on `body`.
  api_response: [
    { key: "response_text", category: "output" },
    { key: BODY_ATTR, category: "output" },
  ],
  // A tool run: what it was asked to do, and what it answered. claude spells
  // the arguments `tool_input` / `tool_parameters`, codex `arguments`,
  // gemini `function_args`; codex carries the result as `output`, grok as `tool_output`.
  tool_result: [
    { key: "tool_input", category: "tool_input" },
    { key: "tool_parameters", category: "tool_input" },
    { key: "arguments", category: "tool_input" },
    { key: "function_args", category: "tool_input" },
    { key: "output", category: "tool_output" },
    { key: "tool_output", category: "tool_output" },
    // A failed run's `error` carries the tool's own stderr or message: its result.
    { key: "error", category: "tool_output" },
    { key: BODY_ATTR, category: TOOL_FREE_TEXT },
  ],
  // A tool the human was asked to approve: the arguments are the whole point.
  tool_decision: [
    { key: "tool_parameters", category: "tool_input" },
    { key: "function_args", category: "tool_input" },
    { key: BODY_ATTR, category: TOOL_FREE_TEXT },
  ],
  session_error: [
    { key: "error", category: SESSION_FREE_TEXT },
    { key: BODY_ATTR, category: SESSION_FREE_TEXT },
  ],
  internal_error: [
    { key: "error", category: SESSION_FREE_TEXT },
    { key: BODY_ATTR, category: SESSION_FREE_TEXT },
  ],
  subtask_invoked: [
    { key: "description", category: TOOL_FREE_TEXT },
    { key: BODY_ATTR, category: TOOL_FREE_TEXT },
  ],
  commit: [
    { key: "message", category: TOOL_FREE_TEXT },
    { key: BODY_ATTR, category: TOOL_FREE_TEXT },
  ],
};

// Raw wire names not in canonical table; looked up by exact spelling to
// prevent namespace variants from bypassing the redaction policy.
const CONTENT_KEYS_BY_RAW_EVENT: Readonly<Record<string, readonly LogContentKey[]>> = {
  api_request_body: [{ key: BODY_ATTR, category: "input" }],
};

/** Free text agents put on events of any kind: error messages, hook runs, routing notes. */
export const AGENT_EVENT_FREE_TEXT_KEYS: readonly string[] = [
  "error.message",
  "error_message",
  "reasoning",
  "system_prompt",
  "hook_definitions",
  "hook_input",
  "hook_output",
  "stdout",
  "stderr",
];

/** Every content key any known event uses, `body` trailing. */
const ALL_CONTENT_KEYS: readonly string[] = [
  ...new Set(
    Object.values(CONTENT_KEYS_BY_EVENT)
      .flatMap((entries) => entries.map((entry) => entry.key))
      .filter((key) => key !== BODY_ATTR),
  ),
  ...AGENT_EVENT_FREE_TEXT_KEYS,
  BODY_ATTR,
];

/**
 * The gate's fallback for an event in neither table: it withholds EVERY key,
 * not just `body`, since a new adapter could otherwise leak `prompt` or
 * `response_text` straight through untouched. Unknown side, so every category gates.
 */
const UNKNOWN_EVENT_CONTENT_KEYS: readonly LogContentKey[] = ALL_CONTENT_KEYS.map((key) => ({
  key,
  category: TOOL_FREE_TEXT,
}));

/** The table entry for an event, or undefined when neither table places it. */
function pickContentKeys(eventName: string): readonly LogContentKey[] | undefined {
  const canonical = normalizeEventName(eventName);
  if (canonical !== null && CONTENT_KEYS_BY_EVENT[canonical]) {
    return CONTENT_KEYS_BY_EVENT[canonical];
  }
  return Object.hasOwn(CONTENT_KEYS_BY_RAW_EVENT, eventName)
    ? CONTENT_KEYS_BY_RAW_EVENT[eventName]
    : undefined;
}

/**
 * What the API's log redaction withholds: every content key present on the
 * record, each behind its own category, or (for an unrecognised event) every
 * key the table knows — always a superset of `contentAttrKeys`.
 */
export function logContentKeys(eventName: string): readonly LogContentKey[] {
  return pickContentKeys(eventName) ?? UNKNOWN_EVENT_CONTENT_KEYS;
}

/** Whether the tables say which keys of an event hold content, so nothing has to be guessed. */
export function hasKnownContentKeys(eventName: string): boolean {
  return pickContentKeys(eventName) !== undefined;
}

/**
 * What read-path enrichment probes for an event's content payload: the FIRST
 * key present. An unrecognised event keeps the plain `body` fallback rather
 * than the gate's wide one — hiding too much is safe, showing the wrong thing isn't.
 */
export function contentAttrKeys(eventName: string): readonly string[] {
  return pickContentKeys(eventName)?.map((entry) => entry.key) ?? [BODY_ATTR];
}

/**
 * Event names only a coding agent sends, so they identify one whatever the scope says. Spelled as
 * sent: another spelling of the same event, such as `slash_command`, can be an application's.
 */
const AGENT_ONLY_EVENTS: ReadonlySet<string> = new Set([
  "user_prompt",
  "assistant_response",
  "tool_result",
  "tool_decision",
  "subtask_invoked",
  "session_context",
  "langwatch.session_context",
  "api_request_body",
  "api_response_body",
]);

/**
 * Whether a log record is a coding agent's. Neither the service name nor a word in the scope is
 * enough: a company's own service or logger can be called `support-copilot` or `gemini_client`.
 */
export function isCodingAgentLog({
  scopeName,
  eventName,
}: {
  scopeName: string;
  eventName: string;
}): boolean {
  return (
    isCodingAgentRecord({ scopeName, recordName: eventName }) || AGENT_ONLY_EVENTS.has(eventName)
  );
}
