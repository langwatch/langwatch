/**
 * The last answer to each question a board's widgets asked, so a card has something to draw when
 * its reader comes back to the board. Kept in the page's React Query cache, which is emptied when
 * another person or session signs in, and never written to disk: its keys name no procedure.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */

import type { ChartQueryResult } from "@langwatch/analytics-contract/chart-frame-protocol";
import { nowInstant } from "@langwatch/time";
import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useMemo } from "react";

import { browserTimeZone } from "../../../behavior/browser-time-zone.ts";

/** How long an answer is kept after it landed. */
export const KEPT_ANSWER_MS = 30 * 60_000;
/** How many answers a page keeps, the oldest going first: about five boards of twenty queries. */
export const KEPT_ANSWERS_MAX = 100;
/** An answer with more rows is not kept, so the whole store stays small; charts draw far fewer. */
export const KEPT_ANSWER_MAX_ROWS = 2_000;

const KEPT_ANSWERS = ["analytics", "dashboard-widget-answer"] as const;

/** Whose answers are kept, and under which chosen period; a refresh of a period keeps its key. */
export interface KeepAnswersFor {
  /** The signed-in member; nothing is kept before one is known. */
  readonly readerId: string | undefined;
  readonly periodKey: string;
}

export interface KeptAnswer {
  readonly result: ChartQueryResult;
  /** Epoch milliseconds. */
  readonly answeredAt: number;
}

/** `asked` is all a run sends but its window, which the period names, and its log ids. */
export interface KeptWidgetAnswers {
  read(asked: object): KeptAnswer | undefined;
  keep(args: { asked: object; result: ChartQueryResult }): void;
  drop(asked: object): void;
}

const NOTHING_KEPT: KeptWidgetAnswers = {
  read: () => void 0,
  keep: () => void 0,
  drop: () => void 0,
};

/** Keeps nothing without `keepFor`, as in the editor, whose runs belong to no board's period. */
export function useKeptWidgetAnswers({
  projectId,
  keepFor,
}: {
  projectId: string;
  keepFor: KeepAnswersFor | undefined;
}): KeptWidgetAnswers {
  const queryClient = useContext(QueryClientContext);
  const readerId = keepFor?.readerId;
  const periodKey = keepFor?.periodKey;

  return useMemo(() => {
    if (!queryClient || readerId === void 0 || periodKey === void 0) return NOTHING_KEPT;
    const keyOf = (asked: object) => [
      ...KEPT_ANSWERS,
      { readerId, projectId, periodKey, timeZone: browserTimeZone(), asked },
    ];
    const drop = (asked: object) =>
      queryClient.removeQueries({ queryKey: keyOf(asked), exact: true });

    return {
      read: (asked) => {
        const kept = queryClient.getQueryState<ChartQueryResult>(keyOf(asked));
        if (!kept?.data) return void 0;
        // The cache's own timer stops while the computer sleeps, so the age is checked too.
        const age = nowInstant().epochMilliseconds - kept.dataUpdatedAt;
        return age > KEPT_ANSWER_MS
          ? void 0
          : { result: kept.data, answeredAt: kept.dataUpdatedAt };
      },
      keep: ({ asked, result }) => {
        // Dropped first: writing over an entry would leave its old removal timer running.
        drop(asked);
        if (result.rows.length > KEPT_ANSWER_MAX_ROWS) return;
        queryClient.setQueryDefaults(KEPT_ANSWERS, { gcTime: KEPT_ANSWER_MS });
        queryClient.setQueryData(keyOf(asked), result);
        const cache = queryClient.getQueryCache();
        const oldestFirst = cache.findAll({ queryKey: KEPT_ANSWERS });
        for (const kept of oldestFirst.slice(0, -KEPT_ANSWERS_MAX)) cache.remove(kept);
      },
      drop,
    };
  }, [queryClient, readerId, projectId, periodKey]);
}
