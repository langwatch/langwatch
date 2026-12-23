/**
 * The size a caller's JSON schema may have before anything compiles it or checks an answer with it
 * on the shared api. Every walk is iterative and stops at the first breach.
 * Decision: ../../adrs/004-a-completion-answers-in-the-callers-schema.md, decisions 8 and 9
 */

/** Values count once (objects, arrays, strings, numbers, booleans, null), a `$ref` as a copy. */
export const INSTANT_EVAL_JSON_SCHEMA_LIMITS = {
  values: 500,
  depth: 128,
  bytes: 64 * 1024,
} as const;

export type InstantEvalJsonSchemaLimit =
  | keyof typeof INSTANT_EVAL_JSON_SCHEMA_LIMITS
  | "references";

export type InstantEvalJsonSchemaSize =
  | Readonly<{ outcome: "within" }>
  | Readonly<{ outcome: "too_large"; limit: InstantEvalJsonSchemaLimit; message: string }>;

const { values: MAX_VALUES, depth: MAX_DEPTH, bytes: MAX_BYTES } = INSTANT_EVAL_JSON_SCHEMA_LIMITS;

const WITHIN: InstantEvalJsonSchemaSize = { outcome: "within" };

/** Keywords holding data, not schemas: a `$ref` inside them is a value, never followed. */
const LITERALS = new Set(["const", "enum", "default", "examples"]);
/** Keywords mapping names to schemas: a key inside is a name the caller chose. */
const NAME_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);
/** References whose target depends on more than this document's JSON Pointers. */
const DYNAMIC_REFERENCES = new Set(["$dynamicRef", "$recursiveRef"]);

/** Whether `schema` (parsed JSON) is within the limits, or the first limit it breaks. */
export function checkInstantEvalJsonSchemaSize(schema: unknown): InstantEvalJsonSchemaSize {
  const shape = shapeOf(schema);
  if (shape.outcome !== "within") return shape;
  // Safe to stringify now: at most MAX_VALUES values, MAX_DEPTH deep.
  const bytes = new TextEncoder().encode(JSON.stringify(schema)).length;
  if (bytes > MAX_BYTES) {
    return tooLarge("bytes", `the json_schema is ${bytes} bytes, over ${MAX_BYTES / 1024} KiB`);
  }
  return unfoldedSizeOf(schema);
}

const TOO_MANY_VALUES = `the json_schema has more than ${MAX_VALUES} values`;

/** The written schema's own value count and nesting depth. */
function shapeOf(schema: unknown): InstantEvalJsonSchemaSize {
  const pending: { node: unknown; depth: number }[] = [{ node: schema, depth: 1 }];
  let values = 0;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    values += 1;
    const { node, depth } = next;
    if (typeof node !== "object" || node === null) continue;
    if (depth > MAX_DEPTH) {
      return tooLarge("depth", `the json_schema nests more than ${MAX_DEPTH} levels deep`);
    }
    const children = Object.values(node);
    if (values + pending.length + children.length > MAX_VALUES) {
      return tooLarge("values", TOO_MANY_VALUES);
    }
    for (const child of children) pending.push({ node: child, depth: depth + 1 });
  }
  return WITHIN;
}

type Mode = "schema" | "names" | "data";
type Child = Readonly<{ node: unknown; mode: Mode }>;
type Frame = { key: object; mode: Mode; children: readonly Child[]; next: number; sum: number };
type Children = Readonly<{ outcome: "read"; children: Child[] }> | InstantEvalJsonSchemaSize;

/** A depth-first count where each object, in each reading, is counted once and reused. */
class Unfolding {
  private readonly done = new Map<Mode, Map<object, number>>([
    ["schema", new Map()],
    ["names", new Map()],
    ["data", new Map()],
  ]);
  private readonly open = new Map<Mode, Set<object>>([
    ["schema", new Set()],
    ["names", new Set()],
    ["data", new Set()],
  ]);
  private readonly stack: Frame[] = [];

  constructor(private readonly root: object) {}

  count(): InstantEvalJsonSchemaSize {
    const entered = this.enter({ node: this.root, mode: "schema" });
    if (entered.outcome !== "within") return entered;
    for (let top = this.stack.at(-1); top !== undefined; top = this.stack.at(-1)) {
      if (top.sum > MAX_VALUES) {
        return tooLarge("values", `${TOO_MANY_VALUES}, counting each $ref as a copy of its target`);
      }
      const stepped = this.step(top);
      if (stepped.outcome !== "within") return stepped;
    }
    return WITHIN;
  }

  private step(top: Frame): InstantEvalJsonSchemaSize {
    const child = top.children[top.next];
    if (child === undefined) {
      this.close(top);
      return WITHIN;
    }
    top.next += 1;
    const { node, mode } = child;
    if (typeof node !== "object" || node === null) {
      top.sum += 1;
      return WITHIN;
    }
    const counted = this.done.get(mode)?.get(node);
    if (counted !== undefined) {
      top.sum += counted;
      return WITHIN;
    }
    if (this.open.get(mode)?.has(node)) return unsupported("the json_schema refers to itself");
    return this.enter({ node, mode });
  }

  private enter({ node, mode }: { node: object; mode: Mode }): InstantEvalJsonSchemaSize {
    const children = childrenOf({ node, mode, root: this.root });
    if (children.outcome !== "read") return children;
    this.open.get(mode)?.add(node);
    this.stack.push({ key: node, mode, children: children.children, next: 0, sum: 1 });
    return WITHIN;
  }

  private close(top: Frame): void {
    this.stack.pop();
    this.open.get(top.mode)?.delete(top.key);
    this.done.get(top.mode)?.set(top.key, top.sum);
    const parent = this.stack.at(-1);
    if (parent) parent.sum += top.sum;
  }
}

/**
 * The value count with every `$ref` unfolded into a copy of its target: what checking an answer
 * walks. A reference to itself, or to anything but a JSON Pointer in this document, is refused.
 */
function unfoldedSizeOf(root: unknown): InstantEvalJsonSchemaSize {
  if (typeof root !== "object" || root === null) return WITHIN;
  return new Unfolding(root).count();
}

/** What a node holds, read as a schema, a map of names to schemas or plain data. */
function childrenOf({ node, mode, root }: { node: object; mode: Mode; root: object }): Children {
  if (Array.isArray(node)) return read(node.map((item) => ({ node: item, mode })));
  const entries = Object.entries(node);
  if (mode !== "schema") {
    const childMode = mode === "names" ? "schema" : "data";
    return read(entries.map(([, value]) => ({ node: value, mode: childMode })));
  }
  const children: Child[] = [];
  for (const [key, value] of entries) {
    const keyword = keywordChildren({ key, value, isRoot: node === root, root });
    if (keyword.outcome !== "read") return keyword;
    children.push(...keyword.children);
  }
  return read(children);
}

/** One keyword of a schema: what it holds, and how each part is read. */
function keywordChildren({
  key,
  value,
  isRoot,
  root,
}: {
  key: string;
  value: unknown;
  isRoot: boolean;
  root: object;
}): Children {
  if (LITERALS.has(key)) return read([{ node: value, mode: "data" }]);
  if (NAME_MAPS.has(key)) return read([{ node: value, mode: "names" }]);
  if (DYNAMIC_REFERENCES.has(key)) return unsupported(`the json_schema uses ${key}`);
  if (key === "$id" && !isRoot) return unsupported("the json_schema sets $id below its root");
  if (key !== "$ref" || typeof value !== "string") return read([{ node: value, mode: "schema" }]);
  const target = targetOf({ reference: value, root });
  if (target.outcome === "unsupported") {
    return unsupported("a $ref must be a plain pointer to a part of the json_schema (#/$defs/...)");
  }
  return read([
    { node: value, mode: "data" },
    { node: target.node, mode: "schema" },
  ]);
}

/**
 * An allow-list, not a deny-list: `#` or `#/` then segments of ASCII letters, digits, `_`, `.`
 * and `-`, the `~0`/`~1` escapes, or `$defs`. Ajv's URI parser reads other characters its own way.
 */
const PLAIN_POINTER = /^#(\/(\$defs|(?:[A-Za-z0-9_.-]|~[01])+))*$/;

type Target = Readonly<{ outcome: "found"; node: unknown }> | Readonly<{ outcome: "unsupported" }>;

/** A plain pointer's target (RFC 6901); one that is not plain, or points to nothing, is refused. */
function targetOf({ reference, root }: { reference: string; root: object }): Target {
  if (!PLAIN_POINTER.test(reference)) return { outcome: "unsupported" };
  const segments = reference === "#" ? [] : reference.slice(2).split("/");
  let node: unknown = root;
  for (const segment of segments) {
    if (segment === "." || segment === "..") return { outcome: "unsupported" };
    const name = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, name)) {
      return { outcome: "unsupported" };
    }
    node = (node as Record<string, unknown>)[name];
  }
  return { outcome: "found", node };
}

function read(children: Child[]): Children {
  return { outcome: "read", children };
}

function unsupported(message: string): InstantEvalJsonSchemaSize {
  return tooLarge("references", message);
}

function tooLarge(limit: InstantEvalJsonSchemaLimit, message: string): InstantEvalJsonSchemaSize {
  return { outcome: "too_large", limit, message };
}
