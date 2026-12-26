import type { Evaluator } from "@langwatch/evaluator-contract";

type VersionedFields = Pick<
  Evaluator,
  "name" | "type" | "config" | "engine" | "workflowId" | "workflowVersionId"
>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Whether two stored values say the same, key order aside. */
export function saysTheSame({ a, b }: { a: unknown; b: unknown }): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Whether a row's config or engine moved on from what a caller read: an engine move is stale. */
export function readDiffers({
  row,
  read,
}: {
  row: Pick<Evaluator, "config" | "engine">;
  read: Pick<Evaluator, "config" | "engine">;
}): boolean {
  return (
    JSON.stringify(canonical(row.config)) !== JSON.stringify(canonical(read.config)) ||
    JSON.stringify(canonical(row.engine ?? null)) !== JSON.stringify(canonical(read.engine ?? null))
  );
}

/** Whether a write changed what a version holds; a save that changes nothing writes none. */
export function evaluatorVersionChanged(input: {
  before: VersionedFields;
  after: VersionedFields;
}): boolean {
  const { before, after } = input;
  return (
    before.name !== after.name ||
    before.type !== after.type ||
    before.workflowId !== after.workflowId ||
    (before.workflowVersionId ?? null) !== (after.workflowVersionId ?? null) ||
    JSON.stringify(canonical(before.config)) !== JSON.stringify(canonical(after.config)) ||
    JSON.stringify(canonical(before.engine ?? null)) !==
      JSON.stringify(canonical(after.engine ?? null))
  );
}
