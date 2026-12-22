/**
 * `/[project]/dashboards` opens My dashboard, made and starred when missing. Who may not make one
 * (Lite, or not the personal project's owner) opens the first board listed, else the first From
 * LangWatch board. The ref keeps a re-run effect (strict mode) from making a second.
 */

import { useEffect, useRef } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { isAnotherMembersProject } from "../../../model/analytics-personal-project.ts";
import {
  curatedBoardPath,
  dashboardsPath,
  MY_DASHBOARD_NAME,
  myDashboardId,
} from "../model/boards.ts";
import { CURATED_BOARDS } from "../model/curated-boards.ts";
import { useSavedDashboards } from "./use-saved-dashboards.ts";

export function useLandingBoard() {
  const host = useAnalyticsHost();
  const saved = useSavedDashboards();
  const utils = analyticsApi.useUtils();
  const create = analyticsApi.boards.create.useMutation();
  const createRequested = useRef(false);
  const projectId = host.project()?.id ?? "";
  const userId = host.userId();
  const { projectSlug, isLoading, loadError } = saved;
  const myId = myDashboardId({ boards: saved.boards, userId });
  // The shell reads this same graph to place the project in view, so it is normally cached.
  const scopeGraph = analyticsApi.organization.getScopeGraph.useQuery({});
  const holdsCreate = host.hasPermission("analytics:create");
  const mayCreate =
    holdsCreate && !isAnotherMembersProject({ graph: scopeGraph.data ?? [], projectId, userId });
  // Whose project it is only decides whether to make a board; a My dashboard opens either way.
  const awaitsOwner =
    holdsCreate && myId === void 0 && scopeGraph.data === void 0 && !scopeGraph.isError;
  const firstListed = saved.boards[0]?.id ?? saved.organizationBoards[0]?.id;
  const landingId = myId ?? (mayCreate ? void 0 : firstListed);
  const firstCurated = CURATED_BOARDS[0]?.templateId;
  const { mutate: createBoard } = create;

  useEffect(() => {
    const knowsWhatToOpen =
      projectSlug && !isLoading && !loadError && userId !== void 0 && !awaitsOwner;
    if (!knowsWhatToOpen) return;
    if (landingId !== void 0) {
      host.navigate(dashboardsPath({ projectSlug, dashboardId: landingId }), { replace: true });
      return;
    }
    if (!mayCreate && firstCurated !== void 0) {
      host.navigate(curatedBoardPath({ projectSlug, templateId: firstCurated }), { replace: true });
      return;
    }
    if (!mayCreate || createRequested.current) return;
    createRequested.current = true;
    createBoard(
      { projectId, name: MY_DASHBOARD_NAME },
      // The re-reads list the new board, which this effect then opens, and its star.
      {
        onSuccess: () => {
          void utils.boards.getAll.invalidate({ projectId });
          void utils.boards.listStarred.invalidate({ projectId });
        },
      },
    );
  }, [
    host,
    utils,
    projectId,
    projectSlug,
    userId,
    isLoading,
    loadError,
    landingId,
    firstCurated,
    mayCreate,
    awaitsOwner,
    createBoard,
  ]);

  const nothingToOpen =
    !mayCreate &&
    Boolean(projectSlug) &&
    !isLoading &&
    !loadError &&
    landingId === void 0 &&
    firstCurated === void 0;
  return { loadError, createError: create.error, nothingToOpen };
}
