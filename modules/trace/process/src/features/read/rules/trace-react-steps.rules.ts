const LABEL_GAP = String.raw`[^\S\n]{0,20}`;
const LABEL_JOINT = String.raw`(?:[^\S\n]|[_-]){0,3}`;

/**
 * A label of an agent that writes its tool calls as plain text (ReAct): in any case, numbered or
 * not, in markdown or not, opening a line (which may be an escaped one) or inside it. A label in
 * quotes of its own is prose naming it. Every repeat is bounded, so the search stays linear.
 */
const STEP_LABEL = new RegExp(
  [
    String.raw`(?:(?<opening>(?:^|(?<=\\n))[ \t\u00a0>#*_"'\x60•+-]{0,20}`,
    String.raw`(?:\d{1,3}[.)])?[ \t*_#"'\x60-]{0,10})`,
    String.raw`|(?<=[^\p{L}\p{N}])(?<!\p{L}[_-]))`,
    String.raw`(?:(?<spoken>thought|final${LABEL_JOINT}answer)`,
    String.raw`|(?<input>action${LABEL_JOINT}(?:\d{1,4}${LABEL_JOINT})?input)`,
    String.raw`|(?<action>action)|(?<observation>observation))`,
    String.raw`[*_]{0,3}${LABEL_GAP}[#(\[]?\d{0,4}[)\]]?[*_]{0,3}${LABEL_GAP}[:：][*_]{0,3}`,
    String.raw`(?!["'\x60](?:[\s.,;)]|$))`,
  ].join(""),
  "gimu",
);
/** What smolagents prints before the list of calls its model asked for. */
export const PRINTED_CALL_LIST = /\bCalling tools:\s*(?=\[\s*\{)/g;

const STEP_LABEL_KINDS = ["spoken", "input", "action", "observation"] as const;

/** A word leading into a label on its line: "Corrective action:" is a heading, not a tool step. */
const ENDS_IN_WORD = /\p{L}[\s*_#"'`]*$/u;

/** All that is shown after an `Action:` label: the tool's name, when it is one word. */
const TOOL_NAME_WORD = /^[*_"'`]{0,4}[\p{L}\p{N}_.-]{1,64}[*_"'`]{0,4}(?:\\n)?$/u;

/** An action that names a tool with its arguments: `Search[...]` or `lookup("...")`. */
const CALL_START = /^[*_"'`]{0,4}[\p{L}\p{N}_.-]{1,64}(?:\[(?!\s*\])|\((?!\s*\)))/u;

/** The end of an action that is only that call. */
const CALL_END = /[\])][*_"'`.;]{0,4}$/;

/** An action written as JSON, fenced or not. */
const JSON_ACTION = /^(?:```\w{0,10}\s{0,5})?\{/;

/** What an action looks like where it names a tool, on its own or with its input. */
const TOOL_SHAPES: readonly RegExp[] = [TOOL_NAME_WORD, CALL_START, JSON_ACTION];

/** One ReAct label in a text, with the markdown before it when it opens its line. */
interface StepLabel {
  kind: (typeof STEP_LABEL_KINDS)[number];
  opensLine: boolean;
  start: number;
  end: number;
  /** What follows it, up to the next label. */
  body: string;
}

/** The labelled steps in all texts of a conversation: a call and its result can be two messages. */
export interface ConversationSteps {
  /** An agent asks for a tool, in labelled steps or in a printed list of calls. */
  asksForTool: boolean;
  /** A line opens with an `Observation:` label. */
  reportsResult: boolean;
}

/**
 * The ReAct labels of a text. One after a word counts only behind another label on its line. A
 * spoken one counts only at the start of a real line: a tool's input or result can hold the words
 * inside a line or after an escaped line break, and what follows would then be shown.
 */
function readStepLabels(value: string): StepLabel[] {
  const labels: Omit<StepLabel, "body">[] = [];
  let previousEnd = 0;
  for (const match of value.matchAll(STEP_LABEL)) {
    const start = match.index;
    const end = start + match[0].length;
    const groups = match.groups ?? {};
    const kind = STEP_LABEL_KINDS.find((name) => groups[name] !== undefined);
    const opensLine = groups.opening !== undefined;
    const followsLabel = previousEnd > 0 && !value.slice(previousEnd, start).includes("\n");
    previousEnd = end;
    const isHeading =
      !opensLine && !followsLabel && ENDS_IN_WORD.test(value.slice(Math.max(0, start - 20), start));
    const opensRealLine = opensLine && (start === 0 || value[start - 1] === "\n");
    const isQuotedWords = kind === "spoken" && !opensRealLine;
    if (kind && !isHeading && !isQuotedWords) labels.push({ kind, opensLine, start, end });
  }

  return labels.map((label, index) => ({
    ...label,
    body: value.slice(label.end, labels[index + 1]?.start),
  }));
}

/** Whether an action is one call and nothing else, as a model writes it when it stops there. */
function isWholeCall(body: string): boolean {
  const text = body.trim();

  return CALL_START.test(text) && CALL_END.test(text);
}

/**
 * Whether labels are an agent's steps: an action's input, an action and what came of it, or an
 * action that is a call, on its own or beside a Thought.
 */
function areToolSteps(labels: readonly StepLabel[]): boolean {
  const kinds = new Set(labels.map(({ kind }) => kind));
  const hasInput = kinds.has("input");
  const hasActionAndResult = kinds.has("action") && kinds.has("observation");
  if (hasInput || hasActionAndResult) return true;

  return labels.some(
    ({ kind, body }) =>
      kind === "action" &&
      (isWholeCall(body) || (kinds.has("spoken") && CALL_START.test(body.trim()))),
  );
}

/** Whether labels ask for a tool once a result is known to follow: a to-do item's words do not. */
function askForTool(labels: readonly StepLabel[]): boolean {
  if (areToolSteps(labels)) return true;
  const isBesideThought = labels.some(({ kind }) => kind === "spoken");

  return labels.some(({ kind, body }) => {
    const text = body.trim();
    if (kind !== "action" || text === "") return false;

    return isBesideThought || TOOL_SHAPES.some((shape) => shape.test(text));
  });
}

const holdsObservationLine = (labels: readonly StepLabel[]): boolean =>
  labels.some(({ kind, opensLine }) => kind === "observation" && opensLine);

/** What one text says of the labelled steps of the conversation it is in. */
export function readStepsInText(value: string): ConversationSteps {
  const labels = readStepLabels(value);

  return {
    asksForTool: value.search(PRINTED_CALL_LIST) >= 0 || askForTool(labels),
    reportsResult: holdsObservationLine(labels),
  };
}

/** Whether labels that are no steps by themselves are the call or the result of another message. */
function belongToSteps({
  labels,
  conversation,
}: {
  labels: readonly StepLabel[];
  conversation: () => ConversationSteps;
}): boolean {
  if (holdsObservationLine(labels)) return conversation().asksForTool;

  return askForTool(labels) && conversation().reportsResult;
}

/** Whether what follows a label may be read: spoken words, a tool's bare name, or nothing. */
function isShownAfterLabel({ kind, body }: { kind: StepLabel["kind"]; body: string }): boolean {
  const text = body.trim();
  if (kind === "spoken" || text === "") return true;

  return kind === "action" && text.length <= 80 && TOOL_NAME_WORD.test(text);
}

/**
 * The text with its ReAct steps hidden: from the first tool label on, only labels, one-word tool
 * names and line-opening Thought or Final Answer text stay. A lone `Action:` or `Observation:` is
 * prose unless its text, or else its `conversation`, holds the other half of the step.
 */
export function hideReactSteps({
  value,
  placeholder,
  conversation,
}: {
  value: string;
  placeholder: string;
  conversation?: () => ConversationSteps;
}): string {
  const labels = readStepLabels(value);
  const isRun = areToolSteps(labels);
  if (!isRun && !(conversation && belongToSteps({ labels, conversation }))) return value;
  const steps = labels.slice(labels.findIndex(({ kind }) => kind !== "spoken"));
  let shown = value.slice(0, steps[0]?.start);
  for (const [index, { kind, start, end, body }] of steps.entries()) {
    const next = steps[index + 1];
    shown += value.slice(start, end);
    if (isShownAfterLabel({ kind, body })) {
      shown += body;
      continue;
    }
    // On the label's own line: a placeholder that opens one with `[` would hide all below it.
    shown += ` ${placeholder}`;
    if (next) shown += next.opensLine ? "\n" : " ";
  }

  return shown;
}
