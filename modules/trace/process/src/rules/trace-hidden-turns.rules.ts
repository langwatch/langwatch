/**
 * The chat turns and tool calls a reader may not see: the text they hold, and the value without it.
 * Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import { isNestedTooDeep, MAX_CONTENT_DEPTH } from "./trace-content-depth.rules.ts";
import { isRecord, parseJsonText, pushAll, textsOf } from "./trace-hidden-text.rules.ts";

const REDACTED = "[REDACTED]";

/** Fields that say which turn or tool call it is: a tool's name or a call's id is not content. */
const TURN_LABEL_KEYS: ReadonlySet<string> = new Set([
  "role",
  "type",
  "name",
  "toolName",
  "tool_name",
  "status",
  "state",
  "id",
  "index",
  "call_id",
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
  "is_error",
  "isError",
]);
/** Fields of a message or a part that hold tool calls or a result: OpenAI, AI SDK and Gemini. */
const TOOL_CALL_KEYS: ReadonlySet<string> = new Set([
  "tool_calls",
  "toolCalls",
  "function_call",
  "functionCall",
  "function_response",
  "functionResponse",
]);
/**
 * The `type` of a block that is a tool call or its result: Anthropic's `tool_use` and
 * `tool_result`, the AI SDK's `tool-call`, OpenAI's `function_call_output`.
 */
const TOOL_BLOCK_TYPE = /(?:^|[_-])tool(?:[_-]|$)|^function_call(?:_output)?$/;

interface HiddenTurnRules {
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}

/** Whether a field of a turn only labels it: a plain value, or the cache setting. */
function isTurnLabel(key: string, value: unknown): boolean {
  if (key === "cache_control") return true;

  return TURN_LABEL_KEYS.has(key) && typeof value !== "object";
}

/** Whether a field of a turn holds calls of its own, labelled the same way. */
function wrapsCalls(key: string): boolean {
  return key === "function" || TOOL_CALL_KEYS.has(key);
}

/** What the fields of a turn say, without its labels, and the calls in it still to be read. */
function readTurnFields(turn: Record<string, unknown>): { texts: string[]; calls: unknown[] } {
  const fields = Object.entries(turn).filter(([key, value]) => !isTurnLabel(key, value));

  return {
    texts: fields.filter(([key]) => !wrapsCalls(key)).flatMap(([, value]) => textsOf(value)),
    calls: fields.filter(([key]) => wrapsCalls(key)).map(([, value]) => value),
  };
}

/** What a hidden turn or tool call says, without its labels. */
function textsOfTurn(turn: unknown): string[] {
  const texts: string[] = [];
  const pending: unknown[] = [turn];
  while (pending.length > 0) {
    const next = pending.pop();
    const node = typeof next === "string" ? (parseJsonText(next) ?? next) : next;
    if (Array.isArray(node)) {
      pushAll<unknown>(pending, node);
    } else if (isRecord(node)) {
      const fields = readTurnFields(node);
      pushAll(texts, fields.texts);
      pushAll(pending, fields.calls);
    } else {
      pushAll(texts, textsOf(node));
    }
  }

  return texts;
}

/** Whether a record as a whole is a turn in a hidden role, or a hidden tool block. */
function isHiddenTurn(record: Record<string, unknown>, rules: HiddenTurnRules): boolean {
  const { role, type } = record;
  if (typeof role === "string" && rules.roles.has(role)) return true;

  return rules.stripToolCalls && typeof type === "string" && TOOL_BLOCK_TYPE.test(type);
}

/** Whether a field holds hidden tool calls. A number under such a name is a count of them. */
function holdsHiddenCalls({
  key,
  value,
  rules,
}: {
  key: string;
  value: unknown;
  rules: HiddenTurnRules;
}): boolean {
  if (!rules.stripToolCalls || !TOOL_CALL_KEYS.has(key)) return false;

  return typeof value === "string" || (typeof value === "object" && value !== null);
}

/** The hidden turns a record is or holds, and the fields of it still to be read. */
function readRecord(
  record: Record<string, unknown>,
  rules: HiddenTurnRules,
): { turns: unknown[]; children: unknown[] } {
  if (isHiddenTurn(record, rules)) return { turns: [record], children: [] };

  const turns: unknown[] = [];
  const children: unknown[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (holdsHiddenCalls({ key, value, rules })) turns.push(value);
    else children.push(value);
  }

  return { turns, children };
}

/** Every chat turn in a hidden role and every hidden tool call of a value, at any depth. */
function hiddenTurnsOf(value: unknown, rules: HiddenTurnRules): unknown[] {
  if (rules.roles.size === 0 && !rules.stripToolCalls) return [];

  const turns: unknown[] = [];
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    const node = typeof next === "string" ? parseJsonText(next) : next;
    if (typeof node === "string") {
      pending.push(node);
    } else if (Array.isArray(node)) {
      pushAll<unknown>(pending, node);
    } else if (isRecord(node)) {
      const read = readRecord(node, rules);
      pushAll(turns, read.turns);
      pushAll(pending, read.children);
    }
  }

  return turns;
}

/** The strings of every chat turn in a hidden role, and of hidden tool calls, at any depth. */
export function hiddenTurnTexts({
  value,
  ...rules
}: HiddenTurnRules & {
  value: unknown;
}): string[] {
  return hiddenTurnsOf(value, rules).flatMap(textsOfTurn);
}

/** Whether a field has nothing in it to hide. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;

  return typeof value === "object" && Object.keys(value).length === 0;
}

/** A hidden turn or tool call with the marker for all it holds but its labels. */
function redactTurn(turn: unknown, depth: number): unknown {
  if (isEmpty(turn)) return turn;
  if (depth >= MAX_CONTENT_DEPTH) return REDACTED;
  if (typeof turn === "string") {
    const parsed = parseJsonText(turn);

    return parsed === undefined ? REDACTED : JSON.stringify(redactTurn(parsed, depth + 1));
  }
  if (Array.isArray(turn)) return turn.map((item) => redactTurn(item, depth + 1));
  if (!isRecord(turn)) return REDACTED;

  return Object.fromEntries(
    Object.entries(turn).map(([key, value]) => {
      if (isTurnLabel(key, value) || isEmpty(value)) return [key, value];

      return [key, wrapsCalls(key) ? redactTurn(value, depth + 1) : REDACTED];
    }),
  );
}

interface TurnRedaction<T> {
  node: T;
  rules: HiddenTurnRules;
  depth: number;
}

function redactTurnsInJson({ node: text, rules, depth }: TurnRedaction<string>): string {
  const parsed = parseJsonText(text);
  if (parsed === undefined) return text;
  if (isNestedTooDeep(parsed)) return hiddenTurnsOf(parsed, rules).length > 0 ? REDACTED : text;
  const redacted = JSON.stringify(redactTurnsIn({ node: parsed, rules, depth: depth + 1 }));

  return redacted === JSON.stringify(parsed) ? text : redacted;
}

function redactTurnsIn({ node, rules, depth }: TurnRedaction<unknown>): unknown {
  if (typeof node === "string") return redactTurnsInJson({ node, rules, depth });
  if (typeof node !== "object" || node === null) return node;
  if (depth >= MAX_CONTENT_DEPTH) return hiddenTurnsOf(node, rules).length > 0 ? REDACTED : node;
  if (Array.isArray(node)) {
    return node.map((item) => redactTurnsIn({ node: item, rules, depth: depth + 1 }));
  }
  if (!isRecord(node)) return node;
  if (isHiddenTurn(node, rules)) return redactTurn(node, depth);

  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [
      key,
      holdsHiddenCalls({ key, value: child, rules })
        ? redactTurn(child, depth + 1)
        : redactTurnsIn({ node: child, rules, depth: depth + 1 }),
    ]),
  );
}

/**
 * A value with the marker for what its hidden turns and tool calls hold, labels kept, in JSON text
 * too. The same value when it holds none; text nested past the bound is hidden whole.
 */
export function redactHiddenTurns<T>({ value, ...rules }: HiddenTurnRules & { value: T }): T {
  if (hiddenTurnsOf(value, rules).length === 0) return value;

  return redactTurnsIn({ node: value, rules, depth: 0 }) as T;
}
