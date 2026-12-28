/** One evaluation's Results tab, read while the editor flag is on (ADR-245). */

import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import {
  DEFAULT_RESULT_WINDOW,
  windowBoundsOf,
  type ResultWindowValue,
} from "../model/online-evaluation-results-words.ts";
import { monitorApi } from "./monitor-api.ts";

/**
 * One evaluation and its results over the window the viewer picked: the window a link named
 * (an alert's, then `window` is null) or seven days to start.
 */
export function useOnlineEvaluationResults({
  projectId,
  monitorId,
  timeZone,
  enabled,
  linked,
  refreshMs,
  now = nowEpochMs,
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  timeZone: string;
  enabled: boolean;
  linked?: { start: number; end: number } | undefined;
  /** How long until the results are read again; false while nothing adds to them. */
  refreshMs: () => number | false;
  now?: () => number;
}) {
  const [window, setWindow] = useState<ResultWindowValue | null>(
    linked ? null : DEFAULT_RESULT_WINDOW,
  );
  // The bounds are fixed when the window is picked, so a re-render never asks for a new key.
  const [bounds, setBounds] = useState(
    () => linked ?? windowBoundsOf({ window: DEFAULT_RESULT_WINDOW, now: now() }),
  );
  const linkKey = linked ? `${linked.start}-${linked.end}` : "";
  const [shownLink, setShownLink] = useState(linkKey);
  if (shownLink !== linkKey) {
    setShownLink(linkKey);
    setWindow(linked ? null : DEFAULT_RESULT_WINDOW);
    setBounds(linked ?? windowBoundsOf({ window: DEFAULT_RESULT_WINDOW, now: now() }));
  }

  const monitor = monitorApi.monitors.getById.useQuery(
    { projectId: projectId ?? "", id: monitorId ?? "" },
    { enabled: !!projectId && !!monitorId },
  );

  const results = monitorApi.evaluations.getOnlineEvaluationResults.useQuery(
    {
      projectId: projectId ?? "",
      monitorId: monitorId ?? "",
      start: bounds.start,
      end: bounds.end,
      timeZone,
    },
    { enabled: !!projectId && !!monitorId && enabled, refetchInterval: refreshMs },
  );

  const pickWindow = (next: ResultWindowValue) => {
    setWindow(next);
    setBounds(windowBoundsOf({ window: next, now: now() }));
  };

  return { monitor, results, window, pickWindow };
}
