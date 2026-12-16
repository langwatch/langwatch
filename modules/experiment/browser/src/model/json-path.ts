/**
 * A small JSONPath reader for filtering result cells: `$`, `.key`, `['key']`, `[0]`, `[-1]`,
 * `[*]`, `.*` and `..key` (any depth). No filter or script expressions.
 * Not jsonpath-plus: it never reports an invalid path and misreads `$['a]b']`.
 */

type JsonPathSegment =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "wildcard" }
  | { kind: "descendant"; key: string | null };

export type JsonPathParse =
  | { ok: true; segments: JsonPathSegment[] }
  | { ok: false; error: string };

const IDENTIFIER = /^[A-Za-z_$][\w$-]*/;

/** A quoted key in brackets, read to its closing quote so a "]" inside it stays in the key. */
const readQuotedKey = (
  path: string,
  at: number,
): { segment: JsonPathSegment; next: number } | string | null => {
  const open = path.slice(at + 1).search(/\S/) + at + 1;
  const quote = path[open];
  if (quote !== "'" && quote !== '"') return null;
  const end = path.indexOf(quote, open + 1);
  if (end === -1) return `Missing closing ${quote} after position ${open}`;
  const close = path.slice(end + 1).search(/\S/) + end + 1;
  if (path[close] !== "]") return `Missing "]" after position ${end}`;
  return { segment: { kind: "key", key: path.slice(open + 1, end) }, next: close + 1 };
};

const readBracket = (
  path: string,
  at: number,
): { segment: JsonPathSegment; next: number } | string => {
  const quoted = readQuotedKey(path, at);
  if (quoted !== null) return quoted;
  const close = path.indexOf("]", at);
  if (close === -1) return `Missing "]" after position ${at}`;
  const inner = path.slice(at + 1, close).trim();
  if (inner === "*") return { segment: { kind: "wildcard" }, next: close + 1 };
  if (/^-?\d+$/.test(inner)) {
    return { segment: { kind: "index", index: Number(inner) }, next: close + 1 };
  }
  return `"[${inner}]" is not a key, an index or *`;
};

const readDotted = (
  path: string,
  at: number,
): { segment: JsonPathSegment; next: number } | string => {
  const descendant = path[at + 1] === ".";
  const start = at + (descendant ? 2 : 1);
  if (path[start] === "*") {
    return {
      segment: descendant ? { kind: "descendant", key: null } : { kind: "wildcard" },
      next: start + 1,
    };
  }
  if (descendant && path[start] === "[") {
    return { segment: { kind: "descendant", key: null }, next: start };
  }
  const name = IDENTIFIER.exec(path.slice(start))?.[0];
  if (!name) return `Expected a key name at position ${start}`;
  return {
    segment: descendant ? { kind: "descendant", key: name } : { kind: "key", key: name },
    next: start + name.length,
  };
};

const readStep = (
  path: string,
  at: number,
): { segment: JsonPathSegment; next: number } | string => {
  if (path[at] === "[") return readBracket(path, at);
  if (path[at] === ".") return readDotted(path, at);
  return `Unexpected "${path[at]}" at position ${at}`;
};

/** Parses a path; a path without the leading `$` is read as starting at the value. */
export const parseJsonPath = (raw: string): JsonPathParse => {
  const path = raw.trim();
  if (path === "") return { ok: false, error: "Enter a path, for example $.answer" };
  let at = path.startsWith("$") ? 1 : 0;
  const segments: JsonPathSegment[] = [];
  if (at === 0 && path[0] !== "." && path[0] !== "[") {
    const step = readDotted(`.${path}`, 0);
    if (typeof step === "string") return { ok: false, error: step };
    segments.push(step.segment);
    at = step.next - 1;
  }
  while (at < path.length) {
    const step = readStep(path, at);
    if (typeof step === "string") return { ok: false, error: step };
    segments.push(step.segment);
    at = step.next;
  }
  return { ok: true, segments };
};

const childrenOf = (node: unknown): unknown[] => {
  if (Array.isArray(node)) return node;
  if (node !== null && typeof node === "object") return Object.values(node);
  return [];
};

const descendantsOf = (node: unknown): unknown[] => {
  const all: unknown[] = [node];
  for (const child of childrenOf(node)) all.push(...descendantsOf(child));
  return all;
};

const keyOf = (node: unknown, key: string): unknown[] => {
  if (node === null || typeof node !== "object" || Array.isArray(node)) return [];
  return Object.hasOwn(node, key) ? [(node as Record<string, unknown>)[key]] : [];
};

const stepOf = (node: unknown, segment: JsonPathSegment): unknown[] => {
  switch (segment.kind) {
    case "key":
      return keyOf(node, segment.key);
    case "index": {
      if (!Array.isArray(node)) return [];
      const index = segment.index < 0 ? node.length + segment.index : segment.index;
      return index >= 0 && index < node.length ? [node[index]] : [];
    }
    case "wildcard":
      return childrenOf(node);
    case "descendant":
      return descendantsOf(node).flatMap((inner) =>
        segment.key === null ? childrenOf(inner) : keyOf(inner, segment.key),
      );
  }
};

/** Every value the parsed path selects inside `value`. */
export const selectJsonPath = (value: unknown, segments: JsonPathSegment[]): unknown[] =>
  segments.reduce<unknown[]>((nodes, segment) => nodes.flatMap((n) => stepOf(n, segment)), [value]);

/** A cell as JSON: a string holding an object or array is read as one. */
export const asJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
};
