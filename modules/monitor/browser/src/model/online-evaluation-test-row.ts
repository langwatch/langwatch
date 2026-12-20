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
