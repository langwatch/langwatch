/**
 * The one derivation of the inbox, shared by the page, the bell and the sidebar count so the
 * three never disagree, and the two of them insight lends the shell. A folder is derived.
 * @see modules/insight/specs/insight-inbox.feature
 */

import { uiTokens } from "@langwatch/module";

import type { InsightEntry } from "./insight.ts";

export type InsightsBellProps = Record<string, never>;

/** The topbar bell with its unread pill and popover (§10.1); draws nothing without a project. */
export const InsightsBellToken = uiTokens("insight").component<InsightsBellProps>("insightsBell");

export type InsightsNavCountProps = Record<string, never>;

/** The unread pill beside the sidebar's Insights entry; draws nothing at zero. */
export const InsightsNavCountToken =
  uiTokens("insight").component<InsightsNavCountProps>("insightsNavCount");

export const INSIGHT_FOLDERS = ["inbox", "postponed", "stale", "archived"] as const;
export type InsightFolder = (typeof INSIGHT_FOLDERS)[number];

const DAY_MS = 86_400_000;

/** When the insight was last confirmed true: renewed by a run, or filed. */
export function insightEffectiveAt(entry: InsightEntry): number {
  return entry.renewedAt ?? entry.filedAt;
}

/** The moment the insight drops to Stale unless something renews it. */
export function insightExpiresAt(entry: InsightEntry): number {
  return insightEffectiveAt(entry) + entry.validDays * DAY_MS;
}

/**
 * Archived once the reader marked it done; Postponed until the date they chose; kept or still
 * valid is Inbox; otherwise Stale. With `release_insight_actions` off (`actionsOn: false`) there
 * is no Postponed folder to show, so a stored postponement is ignored.
 */
export function insightFolder({
  entry,
  now,
  actionsOn = true,
}: {
  entry: InsightEntry;
  now: number;
  actionsOn?: boolean;
}): InsightFolder {
  if (entry.archivedAt !== null) return "archived";
  if (actionsOn && entry.postponedUntil !== null && now < entry.postponedUntil) return "postponed";
  if (entry.keptAt !== null || now < insightExpiresAt(entry)) return "inbox";
  return "stale";
}

export type InsightInbox = Readonly<{
  inbox: readonly InsightEntry[];
  postponed: readonly InsightEntry[];
  stale: readonly InsightEntry[];
  archived: readonly InsightEntry[];
  /** Inbox entries this reader has not seen yet. */
  unseen: readonly InsightEntry[];
  /** What the bell and the sidebar count show. */
  count: number;
}>;

/** `actionsOn` is `release_insight_actions` as the reader sees it; see `insightFolder`. */
export function deriveInsightInbox({
  entries,
  now,
  actionsOn = true,
}: {
  entries: readonly InsightEntry[];
  now: number;
  actionsOn?: boolean;
}): InsightInbox {
  const sorted = entries.toSorted(
    (a, b) => insightEffectiveAt(b) - insightEffectiveAt(a) || a.id.localeCompare(b.id),
  );
  const folders: Record<InsightFolder, InsightEntry[]> = {
    inbox: [],
    postponed: [],
    stale: [],
    archived: [],
  };
  for (const entry of sorted) folders[insightFolder({ entry, now, actionsOn })].push(entry);
  const unseen = folders.inbox.filter((entry) => entry.seenAt === null);

  return {
    ...folders,
    unseen,
    count: unseen.length,
  };
}

/** The body with its section headers removed and collapsed to one line, for previews. */
export function insightSnippet(entry: InsightEntry): string {
  return entry.body
    .replace(/\*\*[^*]+\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
