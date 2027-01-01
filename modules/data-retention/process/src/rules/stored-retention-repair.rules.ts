/**
 * Which stored rows a repair raises, in which updates, and whether a disk has room for one. Pure.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
import type { ResolvedRetention, StoredRetentionClass } from "@langwatch/data-retention-contract";

import type {
  RepairDisk,
  RepairPart,
  RepairPartRows,
  RepairRaise,
} from "../repositories/stored-retention-repair.repository.ts";
import { keepsLonger } from "./retention-period.rules.ts";
import { retentionClassOfTable, settingDaysOf } from "./stored-retention-count.rules.ts";

/** Bounds the ids one update names: each is written into the statement several times. */
const PROJECTS_PER_UPDATE = 1_000;
/** A disk is never filled past this share, so merges and new rows still fit. */
export const LEAST_FREE_SHARE = 0.12;

export type PartitionPlan = Readonly<{
  shortRows: number;
  /** Parts an update rewrites; one with no short row is linked, not written. */
  parts: number;
  rewriteBytes: number;
  /** One update each, run one after another. */
  updates: readonly (readonly RepairRaise[])[];
  /** The rows of projects with no setting, by project: left as they are. */
  skipped: ReadonlyMap<string, number>;
}>;

export function partitionPlanOf({
  table,
  rows,
  parts,
  resolved,
}: {
  table: string;
  rows: readonly RepairPartRows[];
  parts: readonly RepairPart[];
  resolved: ReadonlyMap<string, ResolvedRetention>;
}): PartitionPlan {
  const tableClass = retentionClassOfTable(table).retentionClass;
  const skipped = new Map<string, number>();
  const raised = new Map<string, RaisedProject>();
  const partsWithShortRows = new Set<string>();
  let shortRows = 0;
  for (const row of rows) {
    const retention = resolved.get(row.projectId);
    if (!retention) {
      skipped.set(row.projectId, (skipped.get(row.projectId) ?? 0) + row.rows);
      continue;
    }
    const { projectId, retentionClass, retentionDays } = row;
    const days = settingDaysOf({
      retentionClass: retentionClass ?? tableClass,
      resolved: retention,
    });
    if (!keepsLonger({ days, thanDays: retentionDays })) continue;
    shortRows += row.rows;
    partsWithShortRows.add(row.part);
    raised.set(`${retentionClass}/${projectId}`, { projectId, retentionClass, days });
  }
  const intact = new Set(rows.map(({ part }) => part).filter((p) => !partsWithShortRows.has(p)));
  // A part merged since the count is not known to be intact, so it is taken as rewritten.
  const rewritten = shortRows === 0 ? [] : parts.filter(({ part }) => !intact.has(part));
  return {
    shortRows,
    parts: rewritten.length,
    rewriteBytes: rewritten.reduce((total, { rewriteBytes }) => total + rewriteBytes, 0),
    updates: updatesOf([...raised.values()]),
    skipped,
  };
}

type RaisedProject = Readonly<{
  projectId: string;
  retentionClass: StoredRetentionClass | null;
  days: number;
}>;

function updatesOf(raised: readonly RaisedProject[]): RepairRaise[][] {
  const updates: RepairRaise[][] = [];
  for (let start = 0; start < raised.length; start += PROJECTS_PER_UPDATE) {
    const byClass = new Map<StoredRetentionClass | null, Map<string, number>>();
    for (const { projectId, retentionClass, days } of raised.slice(
      start,
      start + PROJECTS_PER_UPDATE,
    )) {
      const daysByProject = byClass.get(retentionClass) ?? new Map<string, number>();
      byClass.set(retentionClass, daysByProject.set(projectId, days));
    }
    updates.push(
      [...byClass].map(([retentionClass, daysByProject]) => ({ retentionClass, daysByProject })),
    );
  }
  return updates;
}

/** The disks that writing this much would leave with too little free space. */
export function findFullDisks({
  disks,
  rewriteBytes,
}: {
  disks: readonly RepairDisk[];
  rewriteBytes: number;
}): RepairDisk[] {
  return disks.filter(
    ({ freeBytes, totalBytes }) => freeBytes - rewriteBytes < totalBytes * LEAST_FREE_SHARE,
  );
}
