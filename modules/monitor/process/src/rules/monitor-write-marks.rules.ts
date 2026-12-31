/**
 * What a write marks on an online evaluation beside the fields it names.
 * @see modules/monitor/specs/monitor-service.feature
 */
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import type { Monitor } from "@langwatch/monitor-contract";
import { type Instant, toDate } from "@langwatch/time";

import { repurposesMonitor } from "./monitor-system-created.rules.ts";

type Write = Parameters<typeof repurposesMonitor>[0]["write"];

/** The marks a write sets, each absent when the write leaves it as stored. */
type MonitorWriteMarks = { systemCreated?: false; evaluatorSince?: Instant };

/** Those, that a query match answers to the preconditions, and that PII detection keeps its age. */
type StoredMarks = MonitorWriteMarks & { preconditionsAfterQuery?: true; keepsPiiAge?: boolean };

/**
 * Whether a write makes the evaluation run something else: another evaluator, or without one
 * another check. PII detection that only gets a saved evaluator is the same check, so it stays as
 * old as it was (ADR-213).
 */
function movesEvaluation({
  existing,
  write,
}: {
  existing: Pick<Monitor, "evaluatorId" | "checkType">;
  write: Pick<Write, "evaluatorId" | "checkType">;
}): boolean {
  const isMoved = write.evaluatorId !== undefined && write.evaluatorId !== existing.evaluatorId;
  if (existing.evaluatorId !== null) return isMoved;
  if (write.checkType !== existing.checkType) return true;
  return isMoved && existing.checkType !== PII_DETECTION_EVALUATOR;
}

/**
 * A system-created evaluation turned into another workload is billed from this write on, and one
 * that runs something else says since when, so older verdicts are told apart.
 */
export function monitorWriteMarksOf({
  existing,
  write,
  now,
}: {
  existing: Monitor | undefined;
  write: Write;
  now: Instant;
}): MonitorWriteMarks {
  if (existing === undefined) return {};
  return {
    ...(existing.systemCreated === true && repurposesMonitor({ existing, write })
      ? { systemCreated: false }
      : {}),
    ...(movesEvaluation({ existing, write }) ? { evaluatorSince: now } : {}),
  };
}

/** The columns a write's marks set, none for the ones it leaves as stored. */
export function markColumnsOf({
  systemCreated,
  evaluatorSince,
  preconditionsAfterQuery,
  keepsPiiAge,
}: StoredMarks): Partial<
  Pick<Monitor, "systemCreated" | "evaluatorSince" | "preconditionsAfterQuery" | "keepsPiiAge">
> {
  return {
    ...(systemCreated === false ? { systemCreated } : {}),
    ...(evaluatorSince ? { evaluatorSince: toDate(evaluatorSince) } : {}),
    ...(preconditionsAfterQuery ? { preconditionsAfterQuery } : {}),
    ...(keepsPiiAge === undefined ? {} : { keepsPiiAge }),
  };
}
