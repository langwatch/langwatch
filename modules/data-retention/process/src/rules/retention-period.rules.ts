/** How two retention periods compare; 0 keeps forever, so it is the longest. Pure. */
import {
  INDEFINITE_RETENTION_DAYS,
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
