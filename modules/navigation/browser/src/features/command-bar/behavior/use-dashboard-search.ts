import { useMemo } from "react";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { useAnalyticsEntry } from "../../../behavior/use-analytics-entry.ts";
import { useHasOrganizationLibrary } from "../../../behavior/use-product-home.ts";
import { useNavigationHost } from "../../../model/navigation-host.ts";
import type { SearchResult } from "../model/command-bar-types.ts";
import { dashboardSearchResults } from "../model/command-dashboards.ts";

/**
 * The dashboards whose name matches, offered where the bar offers the Dashboards entry: the
 * release flag on, `analytics:view` held and no aggregate project in view. The organization's
 * list is read once and filtered here, so typing asks the server nothing.
 */
export function useDashboardSearch({
  query,
  canFetch,
}: {
  /** The settled query; empty while it is too short to search. */
  query: string;
  canFetch: boolean;
}): { results: SearchResult[]; isLoading: boolean } {
  const host = useNavigationHost();
  const organizationId = host.organization()?.id ?? "";
  const hasOrganizationLibrary = useHasOrganizationLibrary();
  const { leadsToDashboards } = useAnalyticsEntry();
  const isOffered = canFetch && leadsToDashboards;

  const { data: boards, isLoading } = navigationApi.boards.listInOrganization.useQuery(
    { organizationId },
    { enabled: isOffered && organizationId !== "" },
  );

  // A list still cached from before the flag or the grant went must not be offered either.
  const results = useMemo(
    () =>
      isOffered && query !== ""
        ? dashboardSearchResults({ query, boards: boards ?? [], hasOrganizationLibrary })
        : [],
    [isOffered, query, boards, hasOrganizationLibrary],
  );

  return { results, isLoading };
}
