/**
 * The store project (ADR-002, decision 3): where a board made outside a project view is kept,
 * among the projects with Dashboards on where the member may create: the one in view, else the
 * first team project by name, else their personal one. `isClassified`: the pick is final.
 */

import type { DashboardProject } from "@langwatch/dashboard-contract";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { useProjectWorkspaces } from "./use-project-workspaces.ts";

export type StoreProject = {
  storeProject: DashboardProject | undefined;
  /** Whether the store project is a personal one, whose every board is Only me or Organization. */
  isPersonalStore: boolean;
  /** Whether every store project is known personal or team, so the pick no longer changes. */
  isClassified: boolean;
  /** Every project the member may create a board in; the store project is one of them. */
  storeProjects: readonly DashboardProject[];
  /** The store projects a Project board may be kept in: every one but a personal project. */
  teamStoreProjects: readonly DashboardProject[];
  /** The names the boards stored there already have, so a new one is numbered past them. */
  namesInStore: readonly string[];
  /** Whether it also grants `analytics:update`, which a board made Only me or Organization asks. */
  mayShare: boolean;
  isLoading: boolean;
  /** Why the store projects, or their workspaces, could not be read; null while none failed. */
  error: unknown;
  retry: () => void;
};

export function useStoreProject({ enabled = true }: { enabled?: boolean } = {}): StoreProject {
  const host = useAnalyticsHost();
  const organizationId = host.organizationId() ?? "";
  const lastUsedId = host.project()?.id;
  const asks = enabled && organizationId !== "";
  const candidates = analyticsApi.boards.storeProjects.useQuery(
    { organizationId },
    { enabled: asks },
  );
  const listed = analyticsApi.boards.listInOrganization.useQuery(
    { organizationId },
    { enabled: asks },
  );
  const isPending = (read: { data?: unknown; isError: boolean }) =>
    read.data === void 0 && !read.isError;
  const isLoading = asks && (isPending(candidates) || isPending(listed));
  const workspaces = useProjectWorkspaces({ enabled: asks });
  const { workspaceOf } = workspaces;
  const isPersonal = ({ id }: DashboardProject) => workspaceOf(id) === "personal";
  const projects = candidates.data ?? [];
  const teamStoreProjects = projects.filter((project) => !isPersonal(project));
  const read = {
    storeProjects: projects,
    teamStoreProjects,
    isClassified: projects.every(({ id }) => workspaceOf(id) !== "unknown"),
    isLoading,
    // Unclassified, creation stays hidden; a failed graph read is said, never guessed "team".
    error: candidates.error ?? workspaces.error,
    retry: () => {
      void candidates.refetch();
      workspaces.retry();
    },
  };
  const storeProject =
    projects.find((project) => project.id === lastUsedId) ?? teamStoreProjects[0] ?? projects[0];
  if (!storeProject) {
    return { storeProject, isPersonalStore: false, namesInStore: [], mayShare: false, ...read };
  }
  const isPersonalStore = isPersonal(storeProject);
  const update = { projectId: storeProject.id, permission: "analytics:update" };
  const mayShare = host.hasPermissionIn(update);
  const namesInStore = (listed.data ?? [])
    .filter((board) => board.project?.id === storeProject.id)
    .map((board) => board.name);
  return { storeProject, isPersonalStore, namesInStore, mayShare, ...read };
}
