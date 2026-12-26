import type { PickableProject } from "../features/dashboard-widget/model/query-projects.ts";
import { analyticsApi } from "./analytics-api.ts";

/** How far the read of the projects got: a retry of a failed one is loading again. */
export type ReadableProjectsStatus = "loading" | "failed" | "ready";

/** The projects of the organization this member may name on a query, and how their read went. */
export function useReadableProjectsRead({ projectId }: { projectId: string }): {
  projects: PickableProject[];
  status: ReadableProjectsStatus;
  retry: () => void;
} {
  const query = analyticsApi.analytics.lwql.readableProjects.useQuery(
    { projectId },
    { enabled: projectId.length > 0, retry: false },
  );
  const hasFailed = query.isError && !query.isFetching;
  const unread: ReadableProjectsStatus = hasFailed ? "failed" : "loading";

  return {
    projects: query.data?.projects ?? [],
    status: query.data ? "ready" : unread,
    retry: () => void query.refetch(),
  };
}

/** The projects of the organization this member may name on a query; none while loading. */
export function useReadableProjects({ projectId }: { projectId: string }): PickableProject[] {
  return useReadableProjectsRead({ projectId }).projects;
}
