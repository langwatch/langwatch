/**
 * The JSON path `span_output` reads: `$`, then `.name`, `['name']` and `[index]` segments.
 * The validator refuses any other spelling, so hydration never meets one. ADR-248.
 * @see specs/lwql/online-evaluation-functions.feature
 */

/** One step into a JSON value: a key of an object or a position in an array. */
export type LangWatchQLJsonPathSegment =
  | Readonly<{ kind: "key"; key: string }>
  | Readonly<{ kind: "index"; index: number }>;

/** The longest path a caller may write; a variable names a field, not a document. */
export const LWQL_JSON_PATH_MAX_LENGTH = 256;

const DOT_KEY = /^\.([A-Za-z_][A-Za-z0-9_-]*)/;
const QUOTED_KEY = /^\['((?:[^'\\]|\\.)+)'\]/;
const INDEX = /^\[(0|[1-9]\d{0,8})\]/;

/** The segments of a path, or null when it is not one this grammar reads. `$` is none. */
export function parseLangWatchQLJsonPath(path: string): LangWatchQLJsonPathSegment[] | null {
  if (path.length > LWQL_JSON_PATH_MAX_LENGTH || !path.startsWith("$")) return null;
  const segments: LangWatchQLJsonPathSegment[] = [];
  let rest = path.slice(1);
  while (rest !== "") {
    const dot = DOT_KEY.exec(rest);
    const quoted = dot ? null : QUOTED_KEY.exec(rest);
    const index = dot || quoted ? null : INDEX.exec(rest);
    const match = dot ?? quoted ?? index;
    if (!match) return null;
    if (index) segments.push({ kind: "index", index: Number(index[1]) });
    else
      segments.push({ kind: "key", key: (dot?.[1] ?? quoted?.[1] ?? "").replace(/\\(.)/g, "$1") });
    rest = rest.slice(match[0].length);
  }
  return segments;
}

/** Whether a path is one this grammar reads. */
export function isLangWatchQLJsonPath(path: string): boolean {
  return parseLangWatchQLJsonPath(path) !== null;
}

/** The value at the segments; undefined when a step names nothing. */
export function readLangWatchQLJsonPath({
  value,
  segments,
}: {
  value: unknown;
  segments: readonly LangWatchQLJsonPathSegment[];
}): unknown {
  let current = value;
  for (const segment of segments) {
    if (segment.kind === "index") {
      if (!Array.isArray(current)) return undefined;
      current = current[segment.index];
      continue;
    }
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, segment.key)) return undefined;
    current = (current as Record<string, unknown>)[segment.key];
  }
  return current;
}
