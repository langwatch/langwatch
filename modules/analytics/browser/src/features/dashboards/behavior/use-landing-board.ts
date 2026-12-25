/**
 * `/[project]/dashboards` opens My dashboard, made and starred when missing, unless no sidebar
 * would list it (`useFirstBoardPlace`). A member who may not make boards (Lite) opens the first
 * board listed, else the first From LangWatch board. The ref keeps strict mode from making two.
 */

import { ORGANIZATION_DASHBOARDS_PATH } from "@langwatch/analytics-client";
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
import { refreshBoardLists } from "./refresh-board-lists.ts";
import { type FirstBoardPlace, useFirstBoardPlace } from "./use-first-board-place.ts";
import { useSavedDashboards } from "./use-saved-dashboards.ts";

type LandingStep =
  | { kind: "open"; path: string }
  | { kind: "library" | "make" | "wait"; path?: undefined };

/** What the area does next, decided from what has been read so far. */
function landingStep({
  projectSlug,
  landingId,
  firstCurated,
  mayCreate,
  firstBoardPlace,
}: {
  projectSlug: string;
  landingId: string | undefined;
  firstCurated: string | undefined;
  mayCreate: boolean;
  firstBoardPlace: FirstBoardPlace;
}): LandingStep {
  if (landingId !== void 0) {
    return { kind: "open", path: dashboardsPath({ projectSlug, dashboardId: landingId }) };
  }
  if (!mayCreate) {
    return firstCurated === void 0
      ? { kind: "wait" }
      : { kind: "open", path: curatedBoardPath({ projectSlug, templateId: firstCurated }) };
  }
  if (firstBoardPlace === "finding") return { kind: "wait" };
  return { kind: firstBoardPlace === "library" ? "library" : "make" };
}

export function useLandingBoard() {
  const host = useAnalyticsHost();
  const saved = useSavedDashboards();
  const utils = analyticsApi.useUtils();
  const create = analyticsApi.boards.create.useMutation({
    // The re-reads list the new board, which the effect below then opens, and its star. Set here,
    // not on the call, so they also run for a member who left before the board was stored.
    onSuccess: (_board, made) => {
      void refreshBoardLists({ utils, projectId: made.projectId });
    },
  });
  const createRequested = useRef(false);
  const projectId = host.project()?.id ?? "";
  const userId = host.userId();
  const { projectSlug, isLoading, loadError } = saved;
  const myId = myDashboardId({ boards: saved.boards, userId });
  const mayCreate = host.hasPermission("analytics:create");
  // One with no product belongs to no project, so a project never lands on it (ADR-004).
  const firstListed = [...saved.boards, ...saved.organizationBoards].find(
    ({ homeProduct }) => homeProduct !== null,
  )?.id;
  const landingId = myId ?? (mayCreate ? void 0 : firstListed);
  const firstCurated = CURATED_BOARDS[0]?.templateId;
  const { mutate: createBoard } = create;
  const needsFirstBoard = mayCreate && landingId === void 0 && !isLoading && !loadError;
  const firstBoardPlace = useFirstBoardPlace({ enabled: needsFirstBoard });

  const { kind, path } = landingStep({
    projectSlug,
    landingId,
    firstCurated,
    mayCreate,
    firstBoardPlace,
  });

  useEffect(() => {
    if (!projectSlug || isLoading || loadError || userId === void 0) return;
    if (path !== void 0) {
      host.navigate(path, { replace: true });
      return;
    }
    if (kind === "wait" || createRequested.current) return;
    if (kind === "library") {
      host.navigate(ORGANIZATION_DASHBOARDS_PATH, { replace: true });
      return;
    }
    createRequested.current = true;
    createBoard({ projectId, name: MY_DASHBOARD_NAME });
  }, [host, projectId, projectSlug, userId, isLoading, loadError, kind, path, createBoard]);

  const nothingToOpen =
    !mayCreate &&
    Boolean(projectSlug) &&
    !isLoading &&
    !loadError &&
    landingId === void 0 &&
    firstCurated === void 0;
  return { loadError, createError: create.error, nothingToOpen };
}
