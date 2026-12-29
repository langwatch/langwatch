import {
  ORGANIZATION_DASHBOARDS_FLAG,
  organizationAreaBoardAt,
  ORGANIZATION_DASHBOARDS_FLAGS_STALE_TIME_MS,
  organizationDashboardsArea,
  type OrganizationDashboardsArea,
} from "@langwatch/analytics-client";
import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { createContext, useContext, useRef } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import { isOrganizationDashboardsPath } from "../model/products.ts";
import { navigationApi } from "./navigation-api.ts";

/**
 * True inside a shell that shows the failed read: the menu around the message mounts without
 * asking again, so only the reader's "Try again" does.
 */
export const DashboardsReadFailedContext = createContext(false);

export type OrganizationDashboardsRead = {
  area: OrganizationDashboardsArea;
  /** The last failure, kept while a later read runs. */
  error: unknown;
  isReading: boolean;
  readAgain: () => void;
};

/**
 * The organization's Dashboards flag, asked of the organization, with what a failed read needs to
 * be shown and tried again. Asks only when enabled, and leaves a failure the shell shows be.
 */
export function useOrganizationDashboardsRead({
  enabled,
}: {
  enabled: boolean;
}): OrganizationDashboardsRead {
  const isFailureShown = useContext(DashboardsReadFailedContext);
  const organizationId = useNavigationHost().organization()?.id;
  const organizationIds = organizationId === void 0 ? [] : [organizationId];
  const options = {
    enabled: enabled && organizationId !== void 0,
    staleTime: ORGANIZATION_DASHBOARDS_FLAGS_STALE_TIME_MS,
    refetchOnWindowFocus: false,
    retryOnMount: !isFailureShown,
  };
  const dashboards = navigationApi.featureFlag.isEnabledForEachOrganization.useQuery(
    { flag: ORGANIZATION_DASHBOARDS_FLAG, organizationIds },
    options,
  );
  // React Query clears `error` while it reads again, so the last one seen here is kept. A fresh
  // mount has seen none: it is loading, whatever an earlier mount's reads counted.
  const lastError = useRef<unknown>(null);
  if (dashboards.error) lastError.current = dashboards.error;
  const hasFailed = dashboards.errorUpdateCount > 0 && lastError.current !== null;
  const area = organizationDashboardsArea({
    organizationId,
    dashboards: {
      data: dashboards.data,
      hasFailed,
      isRefused: hasFailed && isForbiddenAnswer(lastError.current),
    },
  });
  return {
    area,
    error: lastError.current,
    isReading: dashboards.isFetching,
    readAgain: () => void dashboards.refetch(),
  };
}

/** The answer alone: "open" when the library exists, "closed" with Dashboards off. */
export function useOrganizationDashboardsFlags({
  enabled,
}: {
  enabled: boolean;
}): OrganizationDashboardsArea {
  return useOrganizationDashboardsRead({ enabled }).area;
}

/**
 * Whether the organization's Dashboards area (the library, the pages under `/dashboards/` and
 * each area's board addresses) opens at this address, its flag asked of the organization;
 * "elsewhere" asks nothing.
 */
export function useOrganizationDashboardsArea(): OrganizationDashboardsArea | "elsewhere" {
  const pathname = useNavigationHost().pathname();
  const isLibrary =
    isOrganizationDashboardsPath(pathname) || organizationAreaBoardAt(pathname) !== null;
  const area = useOrganizationDashboardsFlags({ enabled: isLibrary });
  return isLibrary ? area : "elsewhere";
}
