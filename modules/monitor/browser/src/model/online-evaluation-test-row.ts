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

/**
 * The first two text variables, as the trace's input and output usually are; under a single
 * text, the short id and the other values: "trace 7f3a91c2 · tokens 48,210". A trace with no
 * text, such as a query selecting only a matched column, is named by its short id instead.
 */
export function testRowLinesOf({
  traceId,
  variables,
}: {
  traceId: string;
  variables: Readonly<Record<string, unknown>>;
}): TestRowLines {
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
