/** A policy category; a content key goes when any category it can hold is dropped. */
type SpanContentGate = "input" | "output" | "system" | "tools";

/** Content attributes by key, with every category their text can hold. */
type SpanContentKeys = Readonly<Record<string, readonly SpanContentGate[]>>;

const TOOL_INPUT: readonly SpanContentGate[] = ["input", "tools"];
const TOOL_OUTPUT: readonly SpanContentGate[] = ["output", "tools"];
const TOOL_EITHER: readonly SpanContentGate[] = ["input", "output", "tools"];

/**
 * The attributes Claude Code puts text on, per span, under its own names. `new_context` holds
 * what the span adds to the conversation: the prompt, the tool results or both.
 * @see https://code.claude.com/docs/en/monitoring-usage
 */
const CLAUDE_CODE_SPAN_KEYS: Readonly<Record<string, SpanContentKeys>> = {
  "claude_code.interaction": {
    user_prompt: ["input"],
    new_context: ["input"],
  },
  "claude_code.llm_request": {
    new_context: TOOL_INPUT,
    system_reminders: ["input", "system"],
    system_prompt_preview: ["system"],
    user_system_prompt: ["system"],
    "response.model_output": ["output"],
    error: ["input", "output"],
  },
  "claude_code.tool": {
    full_command: TOOL_INPUT,
    bash_command: TOOL_INPUT,
    file_path: TOOL_INPUT,
    tool_input: TOOL_INPUT,
    new_context: TOOL_OUTPUT,
    error: TOOL_OUTPUT,
  },
  "claude_code.tool.execution": { error: TOOL_OUTPUT },
  "claude_code.hook": { hook_definitions: ["tools"], error: TOOL_OUTPUT },
};

/** The `tool.output` event of a tool span: a file's text, a command's output or an edit's diff. */
const CLAUDE_CODE_TOOL_OUTPUT_KEYS: SpanContentKeys = {
  content: TOOL_EITHER,
  diff: TOOL_EITHER,
  output: TOOL_OUTPUT,
  bash_command: TOOL_INPUT,
  file_path: TOOL_INPUT,
};

const CLAUDE_CODE_TOOL_SPAN = "claude_code.tool";
const CLAUDE_CODE_TOOL_OUTPUT_EVENT = "tool.output";

const NO_KEYS: SpanContentKeys = {};

/** One kind of span, or of span event, and the attributes that can hold a named category. */
export interface CodingAgentSpanContentPlace {
  spanName: string;
  /** Null for the span's own attributes. */
  eventName: string | null;
  keys: string[];
}

/** Every place a coding agent's span holds text of the named categories under its own names. */
export function codingAgentSpanContentPlaces({
  categories,
}: {
  categories: readonly SpanContentGate[];
}): CodingAgentSpanContentPlace[] {
  const keysOf = (keys: SpanContentKeys) =>
    Object.keys(keys).filter((key) => keys[key]?.some((gate) => categories.includes(gate)));
  return [
    ...Object.entries(CLAUDE_CODE_SPAN_KEYS).map(([spanName, keys]) => ({
      spanName,
      eventName: null,
      keys: keysOf(keys),
    })),
    {
      spanName: CLAUDE_CODE_TOOL_SPAN,
      eventName: CLAUDE_CODE_TOOL_OUTPUT_EVENT,
      keys: keysOf(CLAUDE_CODE_TOOL_OUTPUT_KEYS),
    },
  ].filter(({ keys }) => keys.length > 0);
}

/** The content attributes a coding agent's span carries under names of its own. */
export function codingAgentSpanContentKeys({ spanName }: { spanName: string }): SpanContentKeys {
  return CLAUDE_CODE_SPAN_KEYS[spanName] ?? NO_KEYS;
}

/** The same for one event of that span. */
export function codingAgentSpanEventContentKeys({
  spanName,
  eventName,
}: {
  spanName: string;
  eventName: string;
}): SpanContentKeys {
  return spanName === CLAUDE_CODE_TOOL_SPAN && eventName === CLAUDE_CODE_TOOL_OUTPUT_EVENT
    ? CLAUDE_CODE_TOOL_OUTPUT_KEYS
    : NO_KEYS;
}
