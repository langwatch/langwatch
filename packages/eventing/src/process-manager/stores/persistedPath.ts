import type { JsonValue } from "../json.ts";

/** The path segment that stands for every item of an array. */
const EVERY_ITEM = "*";

/** Whether the JSON holds one of the strings at the path. */
export function holdsValueAt({
  value,
  path,
  values,
}: {
  value: JsonValue;
  path: readonly string[];
  values: ReadonlySet<string>;
}): boolean {
  const [segment, ...rest] = path;
  if (segment === undefined) return typeof value === "string" && values.has(value);
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    if (segment !== EVERY_ITEM) return false;
    return value.some((item) => holdsValueAt({ value: item, path: rest, values }));
  }
  const child = Object.hasOwn(value, segment) ? value[segment] : undefined;
  return child !== undefined && holdsValueAt({ value: child, path: rest, values });
}

/** The same path for Postgres. Lax, because strict stops at the first item missing a key. */
export function toJsonPath(path: readonly string[]): string {
  const steps = path.map((segment) =>
    segment === EVERY_ITEM ? "[*]" : `.${JSON.stringify(segment)}`,
  );
  return `lax $${steps.join("")}`;
}
