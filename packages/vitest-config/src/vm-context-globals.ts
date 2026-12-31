import { runInThisContext } from "node:vm";

/**
 * A `setupFiles` entry for vm contexts, which vitest gives jsdom's globals and a short list of
 * Node's. It adds what is missing, such as `ReadableStream`, from the worker's own context, so a
 * file finds the globals it would in a process of its own.
 */
const main = runInThisContext("globalThis") as typeof globalThis;

for (const name of Object.getOwnPropertyNames(main)) {
  const property = Object.getOwnPropertyDescriptor(main, name);
  if (property !== undefined && !(name in globalThis))
    Object.defineProperty(globalThis, name, { ...property, configurable: true });
}

// jsdom's own are cut short: no entries in the one, no `subtle` in the other.
for (const name of ["performance", "crypto"] as const) {
  Object.defineProperty(globalThis, name, {
    value: main[name],
    configurable: true,
    writable: true,
  });
}

/**
 * Node's `structuredClone` answers with the main context's `Object` and `Array`, which a check
 * for a plain object refuses in here, so each part of the answer takes this context's prototype.
 */
const cloneInMain = main.structuredClone;
globalThis.structuredClone = <Value>(
  value: Value,
  options?: Parameters<typeof cloneInMain>[1],
): Value => {
  const copy = cloneInMain(value, options);
  adopt(copy, new Set());
  return copy;
};

const PROTOTYPES = new Map<object, object>([
  [main.Object.prototype, Object.prototype],
  [main.Array.prototype, Array.prototype],
  [main.Date.prototype, Date.prototype],
  [main.Map.prototype, Map.prototype],
  [main.Set.prototype, Set.prototype],
]);

function adopt(value: unknown, seen: Set<object>): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  const prototype = PROTOTYPES.get(Object.getPrototypeOf(value) as object);
  if (prototype === undefined) return;
  Object.setPrototypeOf(value, prototype);
  const parts = value instanceof Map || value instanceof Set ? [...value].flat() : [];
  for (const part of [...parts, ...Object.values(value)]) adopt(part, seen);
}
