/** The two lines a Test it row shows for a trace, read from the variables its query selected. */

import { unquote } from "@langwatch/monitor-contract/draft";

import type { JudgedOn } from "./online-evaluation-judged-on.ts";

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
  classifier_timed_out: "The model did not answer in time. Try again in a moment.",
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

/**
 * The lines a conversation transcript adds around its messages: its heading, the totals under it,
 * each turn's header and the rule between turns. A message's own headings and lists are kept.
 */
const TRANSCRIPT_FRAME =
  /^(?:# Conversation(?:\s|$)|## (?:Turn \d+(?:\s·|$)|System$)|- \*\*(?:Turns|Started|Last turn|Total cost|Total tokens):\*\*|---$)/;

/** What a listed row shows of its trace, beyond the trace's own input and output. */
export type TestRowReading = Readonly<{
  note?: string;
  input?: string;
  match?: Readonly<{ label: string; text: string }>;
}>;

/** The text a filter compares with, such as refund in `Input ILIKE '%refund%'`. */
export function filterTextsOf(statement: string): string[] {
  const where = /\bWHERE\b([\s\S]*)$/i.exec(statement)?.[1] ?? "";
  return [...where.matchAll(/'((?:[^'\\]|\\.|'')*)'/g)]
    .map((match) =>
      unquote((match[1] ?? "").replace(/''/g, "'"))
        .replace(/^%+|%+$/g, "")
        .trim(),
    )
    .filter((text) => text.length >= 3 && /\p{L}/u.test(text));
}

const EXCERPT_LEAD = 48;

/** The text from a little before the words it was matched on. */
function excerptAt({ text, index }: { text: string; index: number }): string {
  const start = index <= EXCERPT_LEAD ? 0 : text.indexOf(" ", index - EXCERPT_LEAD) + 1;
  return start === 0 || start > index ? text : `…${text.slice(start)}`;
}

/** The latest message holding one of the texts the query filters on. */
function matchedTurnOf({
  turns,
  texts,
}: {
  turns: readonly ReadableTurn[];
  texts: readonly string[];
}): TestRowReading["match"] {
  for (const turn of turns.toReversed()) {
    if (turn.role === "system" || turn.role === "steps") continue;
    const text = oneLine(turn.text);
    const found = texts.map((one) => text.toLowerCase().indexOf(one.toLowerCase()));
    const index = found.find((position) => position >= 0);
    if (index !== undefined) {
      return { label: TURN_ROLE_WORDS[turn.role], text: excerptAt({ text, index }) };
    }
  }
  return undefined;
}

/** The first text the judge reads that is neither the conversation nor the input or output. */
function otherTextOf(variables: Readonly<Record<string, unknown>>): TestRowReading["match"] {
  for (const [name, value] of Object.entries(variables)) {
    if (["input", "output", "ConversationId"].includes(name) || typeof value !== "string") continue;
    const text = textOf(value);
    if (text !== undefined && turnsOfTranscript(value).length === 0) return { label: name, text };
  }
  return undefined;
}

/**
 * A trace row needs nothing more than its trace. A conversation row shows the message its filter
 * matched, else a text the judge reads beside the conversation, else its last user message.
 */
export function testRowReadingOf({
  conversationId,
  variables,
  filterTexts,
}: {
  conversationId?: string | undefined;
  variables: Readonly<Record<string, unknown>>;
  filterTexts: readonly string[];
}): TestRowReading {
  if (conversationId === undefined) return {};
  const count = turnsOf(variables);
  const note = count === undefined ? {} : { note: `${count} ${count === 1 ? "turn" : "turns"}` };
  const turns = Object.values(variables).flatMap((value) =>
    typeof value === "string" ? turnsOfTranscript(value) : [],
  );
  const match = matchedTurnOf({ turns, texts: filterTexts }) ?? otherTextOf(variables);
  if (match !== undefined) return { ...note, match };
  const asked = turns.findLast((turn) => turn.role === "user")?.text;
  return { ...note, ...(asked === undefined ? {} : { input: asked }) };
}

/** One verdict the member disagreed with, as Langy is told about it. */
export type Disagreement = Readonly<{ traceId: string; verdict: string }>;

/** The question Langy gets: the prompt, the verdicts the member disagreed with, and why. */
export function langyFeedbackQuestionOf({
  judgedOn,
  disagreements,
  note,
}: {
  judgedOn: JudgedOn;
  disagreements: readonly Disagreement[];
  note: string;
}): string {
  const lines = disagreements.map(
    ({ traceId, verdict }) => `- trace ${traceId}: the judge said ${verdict}`,
  );
  return [
    "I am testing an online evaluation and disagree with some of its verdicts.",
    "",
    judgedOn.heading,
    judgedOn.text,
    "",
    "The verdicts I disagree with:",
    ...lines,
    ...(note.trim() ? ["", `Why I disagree: ${note.trim()}`] : []),
    "",
    [
      `Read those traces, then change ${judgedOn.change} in this editor so it judges them the way I expect.`,
      "Make the smallest change that does it: keep the rest of the check word for word,",
      "so everything else it fails today still fails.",
      "Word the new part as a rule that names its result, like the rules already there.",
    ].join(" "),
  ].join("\n");
}

/** One message of a conversation transcript, as an opened Test it row shows it. */
export type ReadableTurn = Readonly<{
  role: "user" | "assistant" | "system" | "error" | "steps";
  text: string;
}>;

export const TURN_ROLE_WORDS: Readonly<Record<ReadableTurn["role"], string>> = {
  user: "User",
  assistant: "Assistant",
  system: "System",
  error: "Error",
  steps: "Steps",
};

/** A variable the judge read, in the shape an opened row shows it to a person. */
export type ReadableVariable =
  | Readonly<{ kind: "turns"; turns: readonly ReadableTurn[] }>
  | Readonly<{ kind: "json"; data: unknown }>
  | Readonly<{ kind: "text"; text: string }>;

const ROLE_MARK = /^(?:\*\*(User|Assistant|Error|Steps):\*\*|##\s+(System))\s*(.*)$/;
/** The line a transcript without its steps writes for the tools a turn used. */
const TOOLS_USED = /^_Used \d+ tools?: (.+)_$/;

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
    const tools = TOOLS_USED.exec(line.trim())?.[1];
    if (tools !== undefined) {
      turns.push({ role: "steps", lines: [tools] });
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
