/**
 * Which part of a patch lets an online evaluation that is on judge more often, or judge more of
 * what it reads. Pure. Spec: specs/langy/langy-spending-confirmation.feature
 */
import {
  cronRunsPerYear,
  monitorQueryLevelOf,
  withoutQueryOnlyPrecondition,
  type Monitor,
  type MonitorPatchInput,
  type MonitorSchedule,
  type MonitorSpendingChange,
} from "@langwatch/monitor-contract";

type Changes = MonitorPatchInput["changes"];
type Change = Readonly<{ monitor: Monitor; changes: Changes }>;

/** More than any rounding of the days in a mean year. */
const ROUNDING = 1e-6;
const MEAN_YEAR_DAYS = 365.2425;

/** Every condition must hold, so only one that is gone or replaced can let more be judged. */
export function conditionsChange({ monitor, changes }: Change): MonitorSpendingChange[] {
  if (changes.preconditions === undefined) return [];
  const after = conditionsOf(changes.preconditions);
  const keepsAll = conditionsOf(monitor.preconditions).every((saved) => after.includes(saved));
  return keepsAll ? [] : [{ kind: "conditions", isEmptied: after.length === 0 }];
}

/** Each condition as one text, whatever order its fields were written in; `{}` holds none. */
function conditionsOf(preconditions: unknown): string[] {
  const kept = withoutQueryOnlyPrecondition(preconditions);
  if (!Array.isArray(kept)) return [];
  return kept.map((condition: unknown) =>
    JSON.stringify(
      typeof condition === "object" && condition !== null
        ? Object.entries(condition).toSorted(([left], [right]) => left.localeCompare(right))
        : condition,
    ),
  );
}

/** More runs, or more days read over all of them; another hour or time zone costs the same. */
export function scheduleChange({ monitor, changes }: Change): MonitorSpendingChange[] {
  const { schedule, level = monitor.level } = changes;
  if (!schedule || monitorQueryLevelOf(level) !== "batch") return [];
  const before = yearOf(monitor.schedule);
  const after = yearOf(schedule);
  if (after.runs > before.runs + ROUNDING) return [{ kind: "schedule", to: "more_runs" }];
  if (after.daysRead > before.daysRead + ROUNDING) return [{ kind: "schedule", to: "more_days" }];
  return [];
}

/** With no window of its own a run reads back to the one before, so every day is read once. */
function yearOf(schedule: MonitorSchedule | null | undefined): { runs: number; daysRead: number } {
  if (!schedule) return { runs: 0, daysRead: 0 };
  const runs = cronRunsPerYear(schedule.cron);
  const { windowDays } = schedule;
  return { runs, daysRead: windowDays === undefined ? MEAN_YEAR_DAYS : runs * windowDays };
}

/** Another way to end, or a shorter wait, judges a conversation sooner or more than once. */
export function endRuleChange({ monitor, changes }: Change): MonitorSpendingChange[] {
  const { endRule: before } = monitor;
  const { endRule: after } = changes;
  const endsAnotherWay =
    (after?.onEndedAttribute === true && !before?.onEndedAttribute) ||
    (!!after?.alsoEndsWhen && after.alsoEndsWhen !== before?.alsoEndsWhen);
  return endsAnotherWay || waitsLess({ monitor, changes }) ? [{ kind: "end_rule" }] : [];
}

/** Without a query, one that waits for no quiet judges on every trace: waiting is what saves. */
function waitsLess({ monitor, changes }: Change): boolean {
  const { query = monitor.query, threadIdleTimeout, endRule } = changes;
  const unset = query ? Infinity : 0;
  const quietOf = (rule: Monitor["endRule"]) => (rule?.quietMinutes ?? unset / 60) * 60;
  const before = monitor.threadIdleTimeout ?? quietOf(monitor.endRule);
  if (threadIdleTimeout !== undefined) return (threadIdleTimeout ?? unset) < before;
  return endRule !== undefined && quietOf(endRule) < before;
}
