/**
 * What register accepts as an agent's input schema (ADR-226, "Schema blow-up"): at most 64 KiB,
 * 64 levels deep and no `$ref` cycle, since the platform never inlines and a recursive schema
 * never ends.
 * @see modules/agent/specs/agent-input-schema.feature
 */

import {
  AgentParameterInvalidError,
  INPUT_SCHEMA_MAX_BYTES,
  INPUT_SCHEMA_MAX_DEPTH,
} from "@langwatch/agent-contract";

const REFERENCE_KEYWORDS = new Set(["$ref", "$dynamicRef", "$recursiveRef"]);
/** Keywords holding values, not schemas: a `$ref` in them is a value link setup resolves. */
const VALUE_KEYWORDS = new Set(["default", "examples", "const", "enum"]);
/** Keywords mapping names to schemas: a key inside is a user's name, never a keyword. */
const NAME_MAP_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

/** A schema reference: the JSON Pointer it sits at, and the one it points to. */
type SchemaReference = { at: string[]; target: string[] };

/** Refuses an input schema over the depth or size cap, or with a `$ref` cycle. */
export function assertStorableInputSchema(schema: Record<string, unknown> | undefined): void {
  if (schema === undefined) return;
  // Before stringifying: JSON.stringify recurses, so a deep enough schema overflows the stack.
  if (nestsDeeperThan({ value: schema, limit: INPUT_SCHEMA_MAX_DEPTH })) {
    throw new AgentParameterInvalidError({
      name: null,
      reason: `the input schema nests more than ${INPUT_SCHEMA_MAX_DEPTH} levels deep`,
    });
  }
  const bytes = Buffer.byteLength(JSON.stringify(schema), "utf8");
  if (bytes > INPUT_SCHEMA_MAX_BYTES) {
    throw new AgentParameterInvalidError({
      name: null,
      reason: `the input schema is ${bytes} bytes, over the ${INPUT_SCHEMA_MAX_BYTES / 1024} KiB limit`,
    });
  }
  const cycle = referenceCycleOf(schema);
  if (cycle.kind === "cycle") {
    throw new AgentParameterInvalidError({
      name: null,
      reason: `the input schema refers to itself at ${cycle.at}; recursive schemas are not accepted`,
    });
  }
}

/** Whether a JSON value nests past `limit`, the root counted as one. Iterative on purpose. */
function nestsDeeperThan({ value, limit }: { value: unknown; limit: number }): boolean {
  const pending: { node: unknown; depth: number }[] = [{ node: value, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, depth } = next;
    if (typeof node !== "object" || node === null) continue;
    if (depth > limit) return true;
    for (const child of Object.values(node)) pending.push({ node: child, depth: depth + 1 });
  }
  return false;
}

/**
 * Where a `$ref` cycle closes, if one does. Following a reference walks its target, which reaches
 * every reference inside that target, so the schema recurses exactly when that graph has a cycle.
 */
function referenceCycleOf(schema: unknown): { kind: "cycle"; at: string } | { kind: "acyclic" } {
  const references = schemaReferences(schema);
  const under = referencesUnder(references);
  const visited: Visited = new Map();
  for (const start of references.keys()) {
    if (visited.has(start)) continue;
    const walk = cycleFrom({ start, references, under, visited });
    if (walk.kind === "cycle") {
      return { kind: "cycle", at: pointerText(references[walk.closing]?.target ?? []) };
    }
  }
  return { kind: "acyclic" };
}

type Visited = Map<number, "open" | "closed">;

/** A depth-first walk from one reference: the one that closes a cycle, if any. */
function cycleFrom({
  start,
  references,
  under,
  visited,
}: {
  start: number;
  references: SchemaReference[];
  under: ReferencesUnder;
  visited: Visited;
}): { kind: "cycle"; closing: number } | { kind: "acyclic" } {
  const following = (index: number): number[] => [
    ...(under.get(pointerKey(references[index]?.target ?? [])) ?? []),
  ];
  visited.set(start, "open");
  const stack = [{ index: start, pending: following(start) }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const next = top.pending.pop();
    if (next === undefined) {
      visited.set(top.index, "closed");
      stack.pop();
      continue;
    }
    const seen = visited.get(next);
    if (seen === "open") return { kind: "cycle", closing: next };
    if (seen === "closed") continue;
    visited.set(next, "open");
    stack.push({ index: next, pending: following(next) });
  }
  return { kind: "acyclic" };
}

/** Each path's references at or below it, in index order, keyed by `pointerKey`. */
type ReferencesUnder = Map<string, number[]>;

/** Indexes every reference under each prefix of its path once, so following one is a lookup. */
function referencesUnder(references: SchemaReference[]): ReferencesUnder {
  const under: ReferencesUnder = new Map();
  references.forEach(({ at }, index) => {
    for (let length = 0; length <= at.length; length++) {
      const key = pointerKey(at.slice(0, length));
      const bucket = under.get(key);
      if (bucket === undefined) under.set(key, [index]);
      else bucket.push(index);
    }
  });
  return under;
}

/**
 * Every in-document JSON Pointer reference of a schema. One to another document, a value link or
 * a plain-name anchor (`#addr`) is skipped: the platform cannot resolve it, so cannot follow it.
 * Inside a name map (`properties`, `$defs`, ...) `default` or `enum` is a name, so is walked.
 */
function schemaReferences(schema: unknown): SchemaReference[] {
  const references: SchemaReference[] = [];
  const pending: { node: unknown; at: string[]; isNameMap: boolean }[] = [
    { node: schema, at: [], isNameMap: false },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, at, isNameMap } = next;
    if (typeof node !== "object" || node === null) continue;
    for (const [key, child] of Object.entries(node)) {
      if (REFERENCE_KEYWORDS.has(key) && typeof child === "string" && isLocalPointer(child)) {
        references.push({ at, target: pointerSegments(child.slice(1)) });
      } else if (isNameMap || !VALUE_KEYWORDS.has(key)) {
        pending.push({
          node: child,
          at: [...at, key],
          isNameMap: !isNameMap && NAME_MAP_KEYWORDS.has(key),
        });
      }
    }
  }
  return references;
}

/** Only an empty fragment or one starting with `/` is a JSON Pointer (RFC 6901, section 6). */
function isLocalPointer(reference: string): boolean {
  return reference === "#" || reference.startsWith("#/");
}

/** A URI fragment's JSON Pointer as its unescaped segments (RFC 6901). */
function pointerSegments(fragment: string): string[] {
  if (fragment === "") return [];
  return fragment
    .split("/")
    .slice(1)
    .map((segment) => decodeSegment(segment).replaceAll("~1", "/").replaceAll("~0", "~"));
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Segments as an escaped JSON Pointer, so a segment holding `/` cannot pose as two. */
function pointerKey(segments: string[]): string {
  return segments.map((segment) => `/${escapeSegment(segment)}`).join("");
}

function escapeSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function pointerText(segments: string[]): string {
  return `#${segments.map((segment) => `/${segment}`).join("")}`;
}
