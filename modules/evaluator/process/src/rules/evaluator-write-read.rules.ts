import type { Evaluator } from "@langwatch/evaluator-contract";

/** What a write that keeps part of the stored engine was made from, for the store to check. */
export function readOf({ config, engine }: Evaluator): Pick<Evaluator, "config" | "engine"> {
  return { config, engine: engine ?? null };
}
