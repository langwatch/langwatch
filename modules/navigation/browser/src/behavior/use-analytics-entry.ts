import { isAggregateProjectKind } from "@langwatch/project-contract";

import { useNavigationHost } from "../model/navigation-host.ts";
import { projectNavItems } from "../model/project-nav-items.ts";
import { useReachableProducts } from "./use-reachable-products.ts";

/**
 * Where the Analytics entry leads, for the sidebar and Quick Search alike; it waits for the
 * flag and the grant so its address never flips under a click. Aggregates stay on analytics.
 * The sidebar offers it only where it opens analytics: Dashboards has its own top entry.
 */
export function useAnalyticsEntry(): {
  path: string;
  leadsToDashboards: boolean;
  isSettled: boolean;
} {
  const host = useNavigationHost();
  const { reachableProducts, isLoading } = useReachableProducts();
  const leadsToDashboards =
    reachableProducts.includes("dashboards") && !isAggregateProjectKind(host.project()?.kind);

  return {
    path: leadsToDashboards ? projectNavItems.dashboards.path : projectNavItems.analytics.path,
    leadsToDashboards,
    isSettled: !isLoading,
  };
}
