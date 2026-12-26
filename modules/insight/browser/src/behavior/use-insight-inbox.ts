/**
 * The inbox read, shared by the page, the bell and the sidebar count: one query, one derivation
 * (`deriveInsightInbox`, told the actions flag), so the three never disagree. The page may read
 * the Team feed instead. It refreshes on read hints; one timer wakes it when a postponement ends.
 */

import {
  deriveInsightInbox,
  type InsightEntry,
  type InsightInbox,
} from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { useEffect, useMemo, useState } from "react";

import { type InsightHostProject, useInsightHost } from "../model/insight-host.ts";
import type { InsightFeed } from "../model/insight-team-feed.ts";
import { insightApi } from "./insight-api.ts";
import { useInsightsUnavailable } from "./use-insights-shown.ts";

/** setTimeout fires at once past this; a longer wait sleeps in steps. */
const LONGEST_TIMEOUT_MS = 2_147_483_647;

function nextPostponementEnd({
  entries,
  now,
}: {
  entries: readonly InsightEntry[] | undefined;
  now: number;
}): number | undefined {
  const ends = (entries ?? []).flatMap(({ postponedUntil }) =>
    postponedUntil !== null && postponedUntil > now ? [postponedUntil] : [],
  );
  return ends.length > 0 ? Math.min(...ends) : undefined;
}

export type InsightInboxReading = Readonly<{
  /** Why nothing is available: the page names an aggregate project; "off" is left to the route. */
  unavailable: "aggregate" | "off" | undefined;
  project: InsightHostProject | undefined;
  inbox: InsightInbox | undefined;
  /** The clock the folders were derived with, so rows print the same "today". */
  now: number;
  isLoading: boolean;
  error: unknown;
  retry: () => void;
}>;

/** `feed` is the person's own unless the page asks for the project's Team feed. */
export function useInsightInbox({
  feed = "mine",
}: { feed?: InsightFeed } = {}): InsightInboxReading {
  const host = useInsightHost();
  const project = host.project();
  const unavailable = useInsightsUnavailable();
  const available = unavailable === undefined;
  const actionsOn = host.isActionsEnabled() === true;
  const scope = { projectId: project?.id ?? "" };
  const mine = insightApi.insights.getAll.useQuery(scope, {
    enabled: available && feed === "mine",
  });
  const team = insightApi.insights.getTeam.useQuery(scope, {
    enabled: available && feed === "team",
  });
  const query = feed === "team" ? team : mine;
  // The moment the timer woke for: a timer that fires a hair early still reads as that moment.
  const [wokeAt, setWokeAt] = useState(0);
  const derived = useMemo(() => {
    const clock = Math.max(nowInstant().epochMilliseconds, wokeAt);
    return {
      now: clock,
      inbox:
        available && query.data
          ? deriveInsightInbox({ entries: query.data, now: clock, actionsOn })
          : undefined,
    };
  }, [available, actionsOn, query.data, wokeAt]);

  const now = derived.now;
  const wakeAt =
    available && actionsOn ? nextPostponementEnd({ entries: query.data, now }) : undefined;
  useEffect(() => {
    if (wakeAt === undefined) return;
    const sleep = Math.min(wakeAt - now, LONGEST_TIMEOUT_MS);
    const timer = setTimeout(
      () => setWokeAt(Math.max(nowInstant().epochMilliseconds, now + sleep)),
      sleep,
    );
    return () => clearTimeout(timer);
  }, [wakeAt, now]);

  return {
    unavailable,
    project,
    inbox: derived.inbox,
    now,
    isLoading: available && query.isLoading,
    error: available ? query.error : null,
    // refetch ignores `enabled`, so a closed rule must not read through it.
    retry: () => {
      if (available) void query.refetch();
    },
  };
}
