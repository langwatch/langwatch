/**
 * `/[project]/dashboards` opens My dashboard, made and starred when missing. A member who may
 * not make boards (Lite) opens the first board listed, else the first From LangWatch board.
 * The ref keeps a re-run effect (strict mode) from making a second.
 */

import { useEffect, useRef } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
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
  const mayCreate = host.hasPermission("analytics:create");
  const firstListed = saved.boards[0]?.id ?? saved.organizationBoards[0]?.id;
  const landingId = myId ?? (mayCreate ? void 0 : firstListed);
  const firstCurated = CURATED_BOARDS[0]?.templateId;
  const { mutate: createBoard } = create;

  useEffect(() => {
    if (!projectSlug || isLoading || loadError || userId === void 0) return;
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
          void utils.boards.listInOrganization.invalidate();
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
