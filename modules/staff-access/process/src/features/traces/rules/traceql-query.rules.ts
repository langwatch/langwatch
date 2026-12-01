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
  return [...written, ...(stage === undefined ? [] : ["|", stage])].join(" ");
}

function selectorOf({ own, condition }: { own: string | null; condition?: string | undefined }) {
  const conditions = [own, condition].flatMap((text) => (text ? [`(${text})`] : []));
  return conditions.length === 0 ? "{ }" : `{ ${conditions.join(" && ")} }`;
}
