/** A parsed TraceQL query and its sent form (ADR-202, amendment 2026-12-01). */

/** One selector's own condition; null for `{ }`. Anything else is text between selectors. */
export type TraceQlPart = Readonly<{ selector: string | null }> | Readonly<{ text: string }>;

export type TraceQlQuery = Readonly<{
  parts: readonly TraceQlPart[];
  isMetrics: boolean;
  /** The organization and project ids its selectors compare with. */
  ids: readonly string[];
}>;

/**
 * The query as sent: every selector with `condition` beside its own, then the closing stage.
 * Selectors are written nowhere else, so none is sent without the condition.
 */
export function traceQlOf({
  query,
  condition,
  stage,
}: {
  query: TraceQlQuery;
  condition?: string | undefined;
  stage?: string | undefined;
}): string {
  const written = query.parts.map((part) =>
    "text" in part ? part.text : selectorOf({ own: part.selector, condition }),
  );
  return laidOut([...written, ...(stage === undefined ? [] : ["|", stage])].join(" "));
}

/** The bytes Tempo's lexer takes at a time, and the room kept on either side of their edge. */
const CHUNK = 1_024;
const ROOM = 4;
const WORD = /(?:"(?:\\.|[^"\\])*"|[^\s"])+/g;

/**
 * Tempo 2.10 loses the rest of a chunk where it looks ahead across its edge, so only a string or
 * spaces lie on one. A query cut there could still parse, without its condition.
 */
function laidOut(query: string): string {
  let written = "";
  for (const [word] of query.matchAll(WORD)) {
    const start = written === "" ? 0 : written.length + 1;
    const quote = word.indexOf('"');
    const end = start + (quote === -1 ? word.length : quote);
    const edge = Math.ceil((end + ROOM) / CHUNK - 1) * CHUNK;
    const isOnEdge = quote !== 0 && edge > 0 && edge > start - ROOM;
    written = isOnEdge ? written.padEnd(edge + ROOM) : written.padEnd(start);
    written += word;
  }
  return written;
}

function selectorOf({ own, condition }: { own: string | null; condition?: string | undefined }) {
  const conditions = [own, condition].flatMap((text) => (text ? [`(${text})`] : []));
  return conditions.length === 0 ? "{ }" : `{ ${conditions.join(" && ")} }`;
}
