/**
 * What a write marks on an online evaluation beside the fields it names.
 * @see modules/monitor/specs/monitor-service.feature
 */
import type { Monitor } from "@langwatch/monitor-contract";
import { type Instant, toDate } from "@langwatch/time";

import { piiSwitchOf, type PiiSwitch } from "./monitor-pii.rules.ts";
import { repurposesMonitor } from "./monitor-system-created.rules.ts";

/** The marks a write sets, each absent when the write leaves it as stored. */
type MonitorWriteMarks = { systemCreated?: false; evaluatorSince?: Instant };

/** Those, that a query match answers to the preconditions, and what switching PII on stores. */
type StoredMarks = MonitorWriteMarks & PiiSwitch & { preconditionsAfterQuery?: true };

/**
 * A system-created evaluation turned into another workload is billed from this write on, and one
 * moved to another evaluator says since when it runs it, so older verdicts are told apart.
 */
export function monitorWriteMarksOf({
  existing,
  write,
  now,
}: {
  existing: Monitor | undefined;
  write: Parameters<typeof repurposesMonitor>[0]["write"];
  now: Instant;
}): MonitorWriteMarks {
  if (existing === undefined) return {};
  const isMoved = write.evaluatorId !== undefined && write.evaluatorId !== existing.evaluatorId;
  return {
    ...(existing.systemCreated === true && repurposesMonitor({ existing, write })
      ? { systemCreated: false }
      : {}),
    ...(isMoved ? { evaluatorSince: now } : {}),
  };
}

/** The columns a write's marks set, none for the ones it leaves as stored. */
export function markColumnsOf({
  systemCreated,
  evaluatorSince,
  preconditionsAfterQuery,
  ...piiSwitch
}: StoredMarks): Partial<
  Pick<Monitor, "systemCreated" | "evaluatorSince" | "preconditionsAfterQuery">
> &
  ReturnType<typeof piiSwitchOf> {
  return {
    ...(systemCreated === false ? { systemCreated } : {}),
    ...(evaluatorSince ? { evaluatorSince: toDate(evaluatorSince) } : {}),
    ...(preconditionsAfterQuery ? { preconditionsAfterQuery } : {}),
    ...piiSwitchOf(piiSwitch),
  };
}
