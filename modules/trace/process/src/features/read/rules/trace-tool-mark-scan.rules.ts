import { wordsOf } from "../../../rules/trace-tool-step.rules.ts";
import { type ConversationSteps, readStepsInText } from "./trace-react-steps.rules.ts";
import {
  hideToolTurnsInText,
  isEmpty,
  isRecord,
  isToolCall,
  isToolResult,
  type JsonRecord,
  MAX_DEPTH,
  openOtlp,
  parseSerialisedString,
  pointsToTool,
  TOOL_TURN_MARKER,
} from "./trace-tool-turn-shapes.rules.ts";

/** Beyond this many values a captured one counts as marked: fail-closed, and bounded work. */
const MAX_VALUES = 20_000;

/** What a request offers a model. It says nothing of a tool that ran, and is never shown. */
export const OFFER_KEYS: ReadonlySet<string> = new Set([
  "tools",
  "functions",
  "function_declarations",
  "functionDeclarations",
  "tool_choice",
  "toolChoice",
]);

const DETAILS =
  "calls?|uses?|invocations?|names?|inputs?|args|arguments|outputs?|results?|responses?|messages?";

/** A name with a tool's word in it, once {@link wordsOf} has split it. */
const MARK_WORDS = new RegExp(
  [
    String.raw`(?:^| )(?:(?:mcp)?(?:tool|function)s?(?:${DETAILS})?`,
    "|observations?|intermediate ?steps?|action ?input",
    "|executable ?code|code ?execution ?result|call ?id)(?: |$)",
  ].join(""),
);

/** A text that is one name (`tool_output`), as in a list of keys and values. */
const ONE_NAME = /^\s*[\w.:-]{1,64}\s*$/;

/** A framework's printed object: `ToolCallResult(tool_name=...`. */
const PRINTED_TOOL_OBJECT = /Tool(?:Call|Result|Message|Output|Selection)\w{0,64}\(/;

/** One record that holds a key of both lists is a tool's call, or one with what came of it. */
const RUN_SHAPES: readonly (readonly [readonly string[], readonly string[]])[] = [
  [
    ["name", "function", "action", "method", "command"],
    ["arguments", "args", "parameters", "params", "action_input", "input", "inputs", "kwargs"],
  ],
  [
    ["input", "inputs", "args", "arguments", "params", "parameters"],
    ["output", "outputs", "result", "results", "return_value"],
  ],
];

function hasMarkWord(name: unknown): boolean {
  return typeof name === "string" && MARK_WORDS.test(wordsOf(name).replaceAll(" . ", " "));
}

/** Whether a field can hold a tool's data: `tool_calls: []` and `function_count: 3` do not. */
function holdsData(value: unknown): boolean {
  if (typeof value === "string") return value !== "";

  return typeof value === "object" && value !== null && !isEmpty(value);
}

/** Whether a record has the shape of a tool's call or of its run, whatever it calls itself. */
export function isRunRecord(record: JsonRecord): boolean {
  const holdsOneOf = (keys: readonly string[]): boolean =>
    keys.some((key) => holdsData(record[key]));

  return RUN_SHAPES.some(([one, other]) => holdsOneOf(one) && holdsOneOf(other));
}

/** Whether what a record says it is, or the class LangChain built it from, is a tool's. */
export function isOfToolKind({ type, role, kind, id }: JsonRecord): boolean {
  return [type, role, kind, ...(Array.isArray(id) ? (id as unknown[]) : [])].some(hasMarkWord);
}

function isMarkedRecord(record: JsonRecord): boolean {
  if (isToolResult(record) || isToolCall(record)) return true;
  if (pointsToTool(record)) return true;
  if (isRunRecord(record) || isOfToolKind(record)) return true;

  return Object.entries(record).some(
    ([key, item]) => !OFFER_KEYS.has(key) && holdsData(item) && hasMarkWord(key),
  );
}

function isMarkedText(text: string): boolean {
  if (ONE_NAME.test(text) && hasMarkWord(text)) return true;
  if (TOOL_TURN_MARKER.test(text) || PRINTED_TOOL_OBJECT.test(text)) return true;

  return hideToolTurnsInText({ value: text, placeholder: "\u0000" }) !== text;
}

/** The values one step below, a string's being what it parses to. Offers are not looked into. */
function valuesBelow(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];

  return Object.entries(value).flatMap(([key, item]) =>
    OFFER_KEYS.has(key) || !holdsData(item) ? [] : [item],
  );
}

/** Whether `accepts` holds for a value and all below it, in its strings too, within the limits. */
function holdsThroughout({
  value,
  accepts,
}: {
  value: unknown;
  accepts: (value: unknown) => boolean;
}): boolean {
  const pending = [{ value, depth: 0 }];
  let seen = 0;
  for (let next = pending.pop(); next; next = pending.pop()) {
    seen++;
    if (next.depth > MAX_DEPTH || seen > MAX_VALUES) return false;
    const current = openOtlp(next.value);
    const inner = typeof current === "string" ? parseSerialisedString(current) : undefined;
    if (inner === undefined && !accepts(current)) return false;
    const below = inner === undefined ? valuesBelow(current) : [inner];
    for (const item of below) pending.push({ value: item, depth: next.depth + 1 });
  }

  return true;
}

/**
 * Whether nothing in a captured value marks a tool's data: no call, result, run, name, printed
 * turn or tool's word in a key, at any depth and inside its strings. False beyond the limits.
 * Offered tools' definitions (`OFFER_KEYS`) are not looked into: they are hidden separately.
 */
export function isFreeOfToolMarks(value: unknown): boolean {
  return holdsThroughout({
    value,
    accepts: (item) =>
      typeof item === "string" ? !isMarkedText(item) : !isRecord(item) || !isMarkedRecord(item),
  });
}

/** Whether no record in a captured value names a role, at any depth and inside its strings. */
export function isFreeOfRoles(value: unknown): boolean {
  return holdsThroughout({ value, accepts: (item) => !isRecord(item) || !("role" in item) });
}

/**
 * The labelled steps (ReAct) all texts of a captured value hold, at any depth and in its strings.
 * Both halves are taken as found beyond the reading limits, so what may be a step is hidden.
 */
export function readConversationSteps(value: unknown): ConversationSteps {
  const found: ConversationSteps = { asksForTool: false, reportsResult: false };
  const isReadWhole = holdsThroughout({
    value,
    accepts: (item) => {
      if (typeof item !== "string") return true;
      const steps = readStepsInText(item);
      found.asksForTool ||= steps.asksForTool;
      found.reportsResult ||= steps.reportsResult;

      return !(found.asksForTool && found.reportsResult);
    },
  });

  return isReadWhole ? found : { asksForTool: true, reportsResult: true };
}
