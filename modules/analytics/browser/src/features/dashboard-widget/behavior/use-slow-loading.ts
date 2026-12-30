/**
 * Whether a widget has been loading for long, so its skeleton can say it is still at it.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */

import { LWQL_SLOW_QUERY_MS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { useEffect, useState } from "react";

/** How long a widget loads before its skeleton says "Slow query, still running…". */
export const SLOW_WIDGET_LOADING_MS = LWQL_SLOW_QUERY_MS;

export function useSlowLoading({ isLoading }: { isLoading: boolean }): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isLoading) return;
    const timer = setTimeout(() => setSlow(true), SLOW_WIDGET_LOADING_MS);
    return () => clearTimeout(timer);
  }, [isLoading]);
  return isLoading && slow;
}
