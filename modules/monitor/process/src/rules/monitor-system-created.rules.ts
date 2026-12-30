/**
 * When an online evaluation the system created stops being that workload: its exemption from
 * billing covers only what the system set up (ADR-266).
 * @see modules/monitor/specs/monitor-service.feature
 */
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  withoutQueryOnlyPrecondition,
  type Monitor,
  type MonitorSchedule,
} from "@langwatch/monitor-contract";

type Repurposing = Readonly<{
  checkType: string;
  evaluatorId?: string | null;
  evaluatorLabel?: string | null;
  level?: string;
  query?: string | null;
  preconditions: unknown;
  schedule?: MonitorSchedule | null;
}>;

/**
 * Whether a write changes what the evaluation runs: its check, evaluator or its deploy label,
 * query or filters, level or schedule. Renaming, pausing, enabling or a new daily cap does not.
 */
export function repurposesMonitor({
  existing,
  write,
}: {
  existing: Pick<
    Monitor,
    | "checkType"
    | "evaluatorId"
    | "evaluatorLabel"
    | "level"
    | "query"
    | "preconditions"
    | "schedule"
  >;
  write: Repurposing;
}): boolean {
  return (
    write.checkType !== existing.checkType ||
    (write.evaluatorId !== undefined && write.evaluatorId !== existing.evaluatorId) ||
    (write.evaluatorLabel !== undefined &&
      (write.evaluatorLabel ?? null) !== (existing.evaluatorLabel ?? null)) ||
    (write.level !== undefined && write.level !== existing.level) ||
    (write.query !== undefined && (write.query ?? null) !== (existing.query ?? null)) ||
    canonical(withoutQueryOnlyPrecondition(write.preconditions)) !==
      canonical(withoutQueryOnlyPrecondition(existing.preconditions)) ||
    (write.schedule !== undefined && !sameSchedule(write.schedule, existing.schedule ?? null))
  );
}

/**
 * Whether a write leaves a query LangWatch wrote as it is stored, so the save asks no reader's
 * access for it: the topic evaluation's until a member repurposes it, and the one a conversation
 * evaluation was moved onto. The same text sent for any other evaluation is the member's own.
 */
export function keepsSystemStatement({
  existing,
  write,
}: {
  existing: Monitor | undefined;
  write: Repurposing;
}): boolean {
  if (!existing?.query) return false;
  if (existing.systemCreated === true) return !repurposesMonitor({ existing, write });
  if (existing.query !== MONITOR_MOVED_CONVERSATION_QUERY) return false;
  return write.query === undefined || write.query === existing.query;
}

function sameSchedule(left: MonitorSchedule | null, right: MonitorSchedule | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.cron === right.cron &&
    left.timezone === right.timezone &&
    left.windowDays === right.windowDays
  );
}

/** JSON with sorted keys, so two equal filters compare equal however their keys are ordered. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}
