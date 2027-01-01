/**
 * One project's stored stamps in one table, set beside the project's setting. Pure.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
import type {
  ResolvedRetention,
  StoredRetentionClass,
  StoredRetentionCount,
} from "@langwatch/data-retention-contract";
import type { BillableDayCount } from "@langwatch/entitlement-contract";

import type { StoredRetentionStampRow } from "../repositories/stored-retention.repository.ts";
import { keepsLonger } from "./retention-period.rules.ts";
import {
  firstPossibleDays,
  maxMissingDaysOf,
  settingDaysOf,
} from "./stored-retention-count.rules.ts";
import { goneDaysOf, meteredKindOf } from "./stored-retention-gone.rules.ts";

/** One stamp of one project in one table, with the setting it follows named. */
export type StoredRetentionStamps = Omit<StoredRetentionStampRow, "retentionClass"> &
  Readonly<{
    table: string;
    retentionClass: StoredRetentionClass;
    isListed: boolean;
    hasDeleteRule: boolean;
  }>;

/** One project's stamps in one table that follow one setting. */
export type StampGroup = Pick<
  StoredRetentionStamps,
  "projectId" | "table" | "retentionClass" | "isListed" | "hasDeleteRule"
> &
  Readonly<{ stamps: readonly StoredRetentionStamps[] }>;
/** What the stamps are set beside. */
export type Measured = Readonly<{
  resolved: ReadonlyMap<string, ResolvedRetention>;
  createdAt: ReadonlyMap<string, number | undefined>;
  /** By project; one the meter could not be read for is absent. */
  metered: ReadonlyMap<string, readonly BillableDayCount[]>;
  nowMs: number;
}>;

/** One group beside its project's setting. */
export function countOf({
  group: { stamps, projectId, table, retentionClass, isListed, hasDeleteRule },
  measured: { resolved, createdAt, metered, nowMs },
}: {
  group: StampGroup;
  measured: Measured;
}): StoredRetentionCount {
  const retention = resolved.get(projectId);
  if (!retention) throw new Error("Stored stamps were read for a project with no setting");
  const settingDays = settingDaysOf({ retentionClass, resolved: retention });
  const oldestDay =
    stamps
      .flatMap((each) => (each.oldestDay === null ? [] : [each.oldestDay]))
      .toSorted()
      .at(0) ?? null;
  const firstDays = firstPossibleDays({
    settingDays,
    createdAtMs: createdAt.get(projectId),
    nowMs,
  });
  const kind = meteredKindOf(table);
  const days = metered.get(projectId)?.filter((each) => each.category === kind);
  return {
    projectId,
    table,
    retentionClass,
    settingDays,
    oldestDay,
    maxMissingDays:
      oldestDay === null || firstDays.length === 0
        ? null
        : maxMissingDaysOf({ oldestDay, firstDays }),
    gone:
      kind === "not_metered" || !days
        ? null
        : goneDaysOf({
            metered: days,
            storedDays: new Set(stamps.flatMap((each) => each.storedDays ?? [])),
            settingDays,
            nowMs,
          }),
    hasDeleteRule,
    isListed,
    stamps: stamps
      .map(({ retentionDays, rows, pastDateRows }) => ({
        retentionDays,
        rows,
        pastDateRows,
        keepsShorter: keepsLonger({ days: settingDays, thanDays: retentionDays }),
        keepsLonger: keepsLonger({ days: retentionDays, thanDays: settingDays }),
      }))
      .toSorted((left, right) => left.retentionDays - right.retentionDays),
  };
}
