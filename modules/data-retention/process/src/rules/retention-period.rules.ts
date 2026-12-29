/** How two retention periods compare; 0 keeps forever, so it is the longest. Pure. */
import {
  INDEFINITE_RETENTION_DAYS,
  MIGRATION_DEFAULT_RETENTION_DAYS,
  type ResolvedRetention,
  type RetentionCategory,
} from "@langwatch/data-retention-contract";

/** Whether `days` keeps rows longer than `thanDays`. */
export function keepsLonger({ days, thanDays }: { days: number; thanDays: number }): boolean {
  if (thanDays === INDEFINITE_RETENTION_DAYS) return false;
  return days === INDEFINITE_RETENTION_DAYS || days > thanDays;
}

/** The longer of the two; the first alone when there is no second. */
export function longerRetentionDays(first: number, second: number | undefined): number {
  if (second === undefined || keepsLonger({ days: first, thanDays: second })) return first;
  return second;
}

/** Whether moving a rule from `from` days (none when undefined) to `to` may keep rows longer. */
export function lengthensRetention({
  from,
  to,
}: {
  from: number | undefined;
  to: number;
}): boolean {
  if (from === undefined) return true;
  if (from === 0) return false;
  return to === 0 || to > from;
}

/** Whether a save keeps fewer days than the scope resolved to before; an unchanged one does not. */
export function shortensRetention({ from, to }: { from: number | undefined; to: number }): boolean {
  if (from === undefined || from === to) return false;
  return !lengthensRetention({ from, to });
}

/** The same days for every category. */
export function sameRetention(days: number): ResolvedRetention {
  return { traces: days, scenarios: days, experiments: days };
}

/**
 * What rows are stamped while no row says whose project they are: never shorter than the stored
 * tables' own default, because a stamp that is too short deletes data and one too long does not.
 */
export function unknownProjectRetention(defaultRetentionDays: number): ResolvedRetention {
  return sameRetention(longerRetentionDays(defaultRetentionDays, MIGRATION_DEFAULT_RETENTION_DAYS));
}

type ProjectsOnPeriods = {
  retention: { category: RetentionCategory; retentionDays: number }[];
  projectIds: string[];
};

/** Projects grouped by the periods they resolve to, so an ask over many projects stays small. */
export function groupedByPeriods({
  resolved,
  categories,
}: {
  resolved: ReadonlyMap<string, ResolvedRetention>;
  categories: readonly RetentionCategory[];
}): ProjectsOnPeriods[] {
  const groups = new Map<string, ProjectsOnPeriods>();
  for (const [projectId, periods] of resolved) {
    const key = categories.map((category) => periods[category]).join("/");
    const retention = categories.map((category) => ({
      category,
      retentionDays: periods[category],
    }));
    const group = groups.get(key) ?? { retention, projectIds: [] };
    group.projectIds.push(projectId);
    groups.set(key, group);
  }
  return [...groups.values()];
}
