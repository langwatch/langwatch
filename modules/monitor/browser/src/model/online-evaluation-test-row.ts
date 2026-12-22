/** The two lines a Test it row shows for a trace, read from the variables its query selected. */

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export type TestRowLines = Readonly<{ title: string; subtitle: string | undefined }>;

/** The last 8 characters of the id, past any "trace_" prefix, which every id shares. */
function shortIdOf(traceId: string): string {
  return traceId.replace(/^trace[_-]/, "").slice(-8);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A value worth a headline: text that is not empty and not a bare number or boolean. */
function textOf(value: unknown): string | undefined {
  if (typeof value !== "string" && (typeof value !== "object" || value === null)) return undefined;
  const text = oneLine(typeof value === "string" ? value : JSON.stringify(value));
  if (text === "" || /^(-?\d+(\.\d+)?|true|false|null|""|\[\]|\{\})$/.test(text)) return undefined;
  return text;
}

function valueWords(value: unknown): string {
  if (typeof value === "number") return NUMBER.format(value);
  if (typeof value === "string") return oneLine(value) || "empty";
  return value === null || value === undefined ? "empty" : JSON.stringify(value);
}

/** The turn count the conversation transcript states in its header ("- **Turns:** 3"). */
function turnsOf(variables: Readonly<Record<string, unknown>>): number | undefined {
  for (const value of Object.values(variables)) {
    if (typeof value !== "string") continue;
    const turns = /\*\*Turns:\*\*\s*(\d+)/.exec(value)?.[1];
    if (turns !== undefined) return Number(turns);
  }
  return undefined;
}

/**
 * A conversation row names its conversation and turns; the transcript stays in the opened row.
 * Under it, the short id of the trace it ends and the values that are not text.
 */
function conversationLinesOf({
  conversationId,
  traceId,
  variables,
}: {
  conversationId: string;
  traceId: string;
  variables: Readonly<Record<string, unknown>>;
}): TestRowLines {
  const turns = turnsOf(variables);
  const turnWords = turns === undefined ? [] : [`${turns} ${turns === 1 ? "turn" : "turns"}`];
  const readout = Object.entries(variables)
    .filter(([name, value]) => textOf(value) === undefined && name !== "ConversationId")
    .map(([name, value]) => `${name} ${valueWords(value)}`);
  return {
    title: [`Conversation ${conversationId}`, ...turnWords].join(" · "),
    subtitle: [`trace ${shortIdOf(traceId)}`, ...readout].join(" · "),
  };
}

/**
 * The first two text variables, as the trace's input and output usually are; under a single
 * text, the short id and the other values: "trace 7f3a91c2 · tokens 48,210". A trace with no
 * text, such as a query selecting only a matched column, is named by its short id instead.
 */
export function testRowLinesOf({
  traceId,
  conversationId,
  variables,
}: {
  traceId: string;
  /** At conversation level, the conversation the row's trace ends. */
  conversationId?: string | undefined;
  variables: Readonly<Record<string, unknown>>;
}): TestRowLines {
  if (conversationId !== undefined) {
    return conversationLinesOf({ conversationId, traceId, variables });
  }
  const entries = Object.entries(variables);
  const texts = entries.flatMap(([, value]) => textOf(value) ?? []);
  const readout = entries
    .filter(([, value]) => textOf(value) === undefined)
    .map(([name, value]) => `${name} ${valueWords(value)}`)
    .join(" · ");
  const [first, second] = texts;
  const trace = `trace ${shortIdOf(traceId)}`;
  if (first === undefined) return { title: trace, subtitle: readout || undefined };
  return { title: first, subtitle: second ?? [trace, readout].filter(Boolean).join(" · ") };
}

/** Why a judge returned no verdict, in plain words, by the reason its details name. */
const SKIP_WORDS: Readonly<Record<string, string>> = {
  nothing_to_judge: "The judge had nothing to read: the variables it reads were empty.",
  classifier_input_too_large: "The text was too long for the model to read.",
  guardrail_stream_chunk: "This was part of a streamed reply; it is judged once the reply ends.",
  classifier_not_configured: "The model is not set up for this project.",
  classifier_rate_limited: "The model was busy. Try again in a moment.",
  classifier_failed: "The model did not answer. Try again in a moment.",
  classifier_provider_unavailable: "The model's provider did not answer. Try again later.",
  classifier_key_invalid: "The model's key is missing or was refused. Check Model providers.",
  query_cost_ceiling: "The cost limit had no room left for this call, so nothing was sent.",
};

/** The words a skipped row shows on hover: a known reason in plain words, else the details. */
export function skipWordsOf(details: string | null): string {
  const reason = /([a-z]+(?:_[a-z]+)+)\s*$/.exec(details?.trim() ?? "")?.[1];
  const words = reason === undefined ? undefined : SKIP_WORDS[reason];
  if (words !== undefined) return words;
  return details?.trim() || "The judge returned no verdict for this trace.";
}

/** Markdown structure a conversation transcript carries around its messages. */
const TRANSCRIPT_FRAME = /^(#{1,6}\s|-\s+\*\*[^*]+:\*\*|---$)/;

/**
 * What the judge reads that the trace's own input and output do not show: the first text
 * variable other than input and output, its markdown frame dropped. Undefined when the
 * variables are the input and output, which the trace row already shows.
 */
export function matchingSnippetOf(
  variables: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const [name, value] of Object.entries(variables)) {
    if (name === "input" || name === "output" || typeof value !== "string") continue;
    const text = value
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !TRANSCRIPT_FRAME.test(line))
      .join(" ");
    if (text !== "") return text;
  }
  return undefined;
}

/** One verdict the member disagreed with, as Langy is told about it. */
export type Disagreement = Readonly<{ traceId: string; verdict: string }>;

/** The question Langy gets: the prompt, the verdicts the member disagreed with, and why. */
export function langyFeedbackQuestionOf({
  prompt,
  disagreements,
  note,
}: {
  prompt: string;
  disagreements: readonly Disagreement[];
  note: string;
}): string {
  const lines = disagreements.map(
    ({ traceId, verdict }) => `- trace ${traceId}: the judge said ${verdict}`,
  );
  return [
    "I am testing an online evaluation and disagree with some of its verdicts.",
    "",
    "The judge's prompt:",
    prompt,
    "",
    "The verdicts I disagree with:",
    ...lines,
    ...(note.trim() ? ["", `What I expected: ${note.trim()}`] : []),
    "",
    "Read those traces and suggest how to change the prompt so it judges them the way I expect.",
  ].join("\n");
}

/** One message of a conversation transcript, as an opened Test it row shows it. */
export type ReadableTurn = Readonly<{
  role: "user" | "assistant" | "system" | "error";
  text: string;
}>;

/** A variable the judge read, in the shape an opened row shows it to a person. */
export type ReadableVariable =
  | Readonly<{ kind: "turns"; turns: readonly ReadableTurn[] }>
  | Readonly<{ kind: "json"; data: unknown }>
  | Readonly<{ kind: "text"; text: string }>;

const ROLE_MARK = /^(?:\*\*(User|Assistant|Error):\*\*|##\s+(System))\s*(.*)$/;

function parsedJsonOf(text: string): unknown {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/** A transcript's messages, its headings, metadata bullets and turn headers dropped. */
function turnsOfTranscript(text: string): ReadableTurn[] {
  const turns: { role: ReadableTurn["role"]; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const mark = ROLE_MARK.exec(line.trim());
    if (mark) {
      const role = (mark[1] ?? mark[2] ?? "").toLowerCase() as ReadableTurn["role"];
      turns.push({ role, lines: mark[3] ? [mark[3]] : [] });
      continue;
    }
    const current = turns.at(-1);
    if (current === undefined || TRANSCRIPT_FRAME.test(line.trim())) continue;
    current.lines.push(line);
  }
  return turns
    .map(({ role, lines }) => ({ role, text: lines.join("\n").trim() }))
    .filter((turn) => turn.text !== "");
}

/** Reads a variable for a person: a transcript as its messages, JSON as a tree, else its text. */
export function readableVariableOf(value: unknown): ReadableVariable {
  if (typeof value === "object" && value !== null) return { kind: "json", data: value };
  if (typeof value !== "string") {
    return {
      kind: "text",
      text: value === null || value === undefined ? "empty" : JSON.stringify(value),
    };
  }
  const json = parsedJsonOf(value);
  if (json !== undefined) return { kind: "json", data: json };
  const turns = turnsOfTranscript(value);
  if (turns.length > 0) return { kind: "turns", turns };
  return { kind: "text", text: value.trim() === "" ? "empty" : value.trim() };
}
