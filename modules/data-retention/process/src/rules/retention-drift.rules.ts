/**
 * What counts as drift between the days stored rows are stamped with and the setting. Pure.
 * Spec: modules/data-retention/specs/retention-drift-check.feature
 */
import { z } from "zod";

import { keepsLonger } from "./retention-period.rules.ts";

export const storedRetentionStampSchema = z.object({
  retentionDays: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
});
export type StoredRetentionStamp = z.infer<typeof storedRetentionStampSchema>;

/** `deferred`: a shorter save left unapplied, or a rewrite that is held; else `unexpected`. */
export const retentionDriftKindSchema = z.enum(["unexpected", "deferred"]);
export type RetentionDriftKind = z.infer<typeof retentionDriftKindSchema>;

/** The stamps that differ from the period the project resolves to now, summed over its tables. */
export function driftedStamps({
  expectedDays,
  stamps,
}: {
  expectedDays: number;
  stamps: readonly StoredRetentionStamp[];
}): StoredRetentionStamp[] {
  const rowsByDays = new Map<number, number>();
  for (const { retentionDays, rows } of stamps) {
    if (rows === 0 || retentionDays === expectedDays) continue;
    rowsByDays.set(retentionDays, (rowsByDays.get(retentionDays) ?? 0) + rows);
  }
  return [...rowsByDays]
    .map(([retentionDays, rows]) => ({ retentionDays, rows }))
    .toSorted((left, right) => left.retentionDays - right.retentionDays);
}

/** The rows on another period than the setting, per table. */
export function driftedRowsByTable({
  expectedDays,
  stamps,
}: {
  expectedDays: number;
  stamps: readonly (StoredRetentionStamp & { table: string })[];
}): Record<string, number> {
  const rowsByTable: Record<string, number> = {};
  for (const { table, retentionDays, rows } of stamps) {
    if (retentionDays === expectedDays) continue;
    rowsByTable[table] = (rowsByTable[table] ?? 0) + rows;
  }
  return rowsByTable;
}

/**
 * Deferred only when every drifted stamp is one the check expects: rows kept longer while a shorter
 * save awaits its apply, and rows kept shorter while the project's rewrites are held.
 */
export function retentionDriftKind({
  expectedDays,
  found,
  deferredShortening,
  rewritesHeld,
}: {
  expectedDays: number;
  found: readonly StoredRetentionStamp[];
  deferredShortening: boolean;
  rewritesHeld: boolean;
}): RetentionDriftKind {
  const allExpected = found.every((stamp) =>
    keepsLonger({ days: stamp.retentionDays, thanDays: expectedDays })
      ? deferredShortening
      : rewritesHeld,
  );
  return allExpected ? "deferred" : "unexpected";
}
