/**
 * Where a board the organization in view does not hold opens instead: one `boards.resolve` per
 * other organization the member belongs to, each asked under that organization's own grants, so
 * only an organization that would open it for them is ever named.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  type BoardElsewhere,
  boardElsewhere,
  otherMemberOrganizations,
} from "../model/organization-board.ts";

/** Asked only once the organization in view has answered that the board is not there. */
export function useBoardElsewhere(): BoardElsewhere {
  const host = useAnalyticsHost();
  const dashboardId = host.route().params.dashboardId ?? "";
  // Neither read is retried: a failing one would hold the not-available page on a spinner.
  const graph = analyticsApi.organization.getScopeGraph.useQuery({}, { retry: false });
  const organizations = otherMemberOrganizations({
    graph: graph.data ?? [],
    organizationId: host.organizationId(),
  });
  const tries = analyticsApi.useQueries((t) =>
    organizations.map(({ id }) =>
      t.boards.resolve({ organizationId: id, dashboardId }, { retry: false }),
    ),
  );

  if (graph.isError) return { kind: "nowhere" };
  if (!graph.data) return { kind: "looking" };
  return boardElsewhere({
    organizations,
    // A failed refetch keeps its last answer; it must not still offer the switch.
    tries: tries.map(({ data, isError }) => ({
      board: isError ? void 0 : data,
      settled: data !== void 0 || isError,
    })),
  });
}
