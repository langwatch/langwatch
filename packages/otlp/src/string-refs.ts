/** One text below an OTLP value: `owner[key]` holds it, so a pass can write it back in place. */
export type OtlpStringRef = {
  owner: Record<string, unknown>;
  key: string;
  /** The dotted path the walk took to reach it, from the caller's prefix. */
  path: string;
  /** The OTLP attribute this text belongs to, when it sits under one: its nearest named entry. */
  attributeName?: string;
};

/** A list or object below the depth limit: `owner[key]` holds it, not walked any further. */
export type OtlpTooDeepRef = {
  owner: Record<string, unknown>;
  key: string;
  attributeName?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const NESTING_KEYS: ReadonlySet<string> = new Set(["arrayValue", "kvlistValue"]);

type Walk = {
  prefix: string;
  refs: OtlpStringRef[];
  attributeName?: string | undefined;
  limit?: { depth: number; tooDeep: OtlpTooDeepRef[] } | undefined;
  /** A name every text below keeps, such as a secret's, instead of a nearer entry's. */
  keepsName?: ((name: string) => boolean) | undefined;
  depth?: number;
};

/**
 * Collects every `stringValue` text below `value` into `refs`, named by its nearest `{ key,
 * value }` entry (or an outer name `keepsName` keeps) for the sensitive-name rules. With `limit`,
 * a list or object more than `limit.depth` lists and objects deep goes to `limit.tooDeep`.
 */
export function collectOtlpStringRefs({ value, ...walk }: Walk & { value: unknown }): void {
  if (Array.isArray(value)) {
    value.forEach((child, index) =>
      collectOtlpStringRefs({ ...walk, value: child, prefix: `${walk.prefix}.${index}` }),
    );
    return;
  }
  if (!isRecord(value)) return;
  const inherited = walk.attributeName;
  const keeps = inherited !== undefined && walk.keepsName?.(inherited) === true;
  const ownName =
    typeof value.key === "string" && "value" in value && !keeps ? value.key : inherited;
  for (const [key, child] of Object.entries(value)) {
    collectField({ owner: value, key, child, ownName, walk });
  }
}

/** One field of an object the walk is in: a text it keeps, or a value it walks into. */
function collectField({
  owner,
  key,
  child,
  ownName,
  walk,
}: {
  owner: Record<string, unknown>;
  key: string;
  child: unknown;
  ownName: string | undefined;
  walk: Walk;
}): void {
  const { prefix, refs, attributeName, limit, depth = 0 } = walk;
  const path = prefix ? `${prefix}.${key}` : key;
  if (key === "stringValue" && typeof child === "string") {
    refs.push({ owner, key, path, attributeName });
    return;
  }
  const nests = NESTING_KEYS.has(key) && isRecord(child);
  if (nests && limit && depth >= limit.depth) {
    limit.tooDeep.push({ owner, key, attributeName: ownName });
    return;
  }
  collectOtlpStringRefs({
    ...walk,
    value: child,
    prefix: path,
    attributeName: ownName,
    depth: nests ? depth + 1 : depth,
  });
}
