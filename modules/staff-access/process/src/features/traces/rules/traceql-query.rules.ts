/** A parsed TraceQL query and its sent form (ADR-202, amendment 2026-12-01). */
import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";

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
 * @throws {StaffTraceQueryRefusedError} for text that is not ASCII, or a word longer than a chunk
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
  // Positions are counted in characters, which are Tempo's bytes only where all are ASCII.
  if (!/^[\x20-\x7e]*$/.test(query)) {
    throw new StaffTraceQueryRefusedError({ reason: "it is not sent as plain ASCII" });
  }
  let written = "";
  for (const [word] of query.matchAll(WORD)) {
    const start = written === "" ? 0 : written.length + 1;
    const quote = word.indexOf('"');
    const end = start + (quote === -1 ? word.length : quote);
    // A word longer than a chunk crosses an edge wherever it starts.
    if (end - start > CHUNK - 2 * ROOM) {
      throw new StaffTraceQueryRefusedError({ reason: "one of its words is too long to send" });
    }
    const edge = Math.ceil((end + ROOM) / CHUNK - 1) * CHUNK;
    const isOnEdge = quote !== 0 && edge > 0 && edge > start - ROOM;
    written = isOnEdge ? written.padEnd(edge + ROOM) : written.padEnd(start);
    written += word;
  }
  return written;
}

function selectorOf({ own, condition }: { own: string | null; condition?: string | undefined }) {
  // A condition of no text would widen the selector, so it matches nothing instead.
  const conditions = [own, condition].flatMap((text) =>
    typeof text === "string" ? [`(${text || "false"})`] : [],
  );
  return conditions.length === 0 ? "{ }" : `{ ${conditions.join(" && ")} }`;
}
