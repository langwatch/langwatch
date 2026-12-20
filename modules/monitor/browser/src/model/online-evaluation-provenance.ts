/**
 * Who created an online evaluation, when, and when it last judged a trace: the list's
 * answer to an evaluation nobody remembers setting up.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { format, formatDistanceToNow } from "@langwatch/time";

/** "Created by Ana on 3 Dec 2026", "Created 3 Dec 2026", or null with nothing to say. */
export function createdWordsOf({
  createdByName,
  createdAt,
}: {
  createdByName: string | null;
  createdAt: number | null;
}): string | null {
  const on = createdAt === null ? null : format(createdAt, "d MMM yyyy");
  if (createdByName && on) return `Created by ${createdByName} on ${on}`;
  if (createdByName) return `Created by ${createdByName}`;
  return on ? `Created ${on}` : null;
}

/** "Last ran 2 hours ago"; null when it has not run in the window or the server did not say. */
export function lastRunWordsOf(lastRunAt: number | null | undefined): string | null {
  if (lastRunAt === null || lastRunAt === undefined) return null;
  return `Last ran ${formatDistanceToNow(lastRunAt, { addSuffix: true })}`;
}
