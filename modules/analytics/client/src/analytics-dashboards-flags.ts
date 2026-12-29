/**
 * The flag the organization's Dashboards area opens behind, asked of the organization
 * (ADR-002, decision 6). Navigation and analytics both read it from here, so the shell and the
 * pages never disagree.
 */
export const ORGANIZATION_DASHBOARDS_FLAG = "release_dashboards";

/** How long a read of it stays fresh: the browser's flag cadence, five minutes. */
export const ORGANIZATION_DASHBOARDS_FLAGS_STALE_TIME_MS = 5 * 60_000;

/** One flag's read for a set of organizations, as `isEnabledForEachOrganization` answers it. */
export type OrganizationFlagRead = {
  data?: { enabledByOrganizationId?: Record<string, boolean> };
  /** A read has failed, true while a later one runs. */
  hasFailed?: boolean;
  /** The failure was the server refusing this reader, which asking again cannot change. */
  isRefused?: boolean;
};

/** "closed" with Dashboards off for the organization, "open" with it on, "failed" unknown. */
export type OrganizationDashboardsArea = "loading" | "open" | "closed" | "failed";

/**
 * Whether the area opens: "loading" until the organization resolves and the read answers, so a
 * slow organization never reads as shut. An answer held outlasts a failed refetch. With none
 * held a refusal is off, and any other failure is "failed", for nobody switched Dashboards off.
 */
export function organizationDashboardsArea({
  organizationId,
  dashboards,
}: {
  organizationId: string | undefined;
  dashboards: OrganizationFlagRead;
}): OrganizationDashboardsArea {
  if (organizationId === void 0) return "loading";
  const { data, hasFailed, isRefused } = dashboards;
  if (data !== void 0) {
    return data.enabledByOrganizationId?.[organizationId] === true ? "open" : "closed";
  }
  if (isRefused === true) return "closed";
  return hasFailed === true ? "failed" : "loading";
}
