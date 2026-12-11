/**
 * A board's create, duplicate and delete over `boards.*`, from the library or a product
 * sidebar. A new board or copy is stored in the store project (`use-store-project.ts`); a delete
 * goes to the board's own project. Failures travel raw to the host (#5984). ADR-002.
 */

import { areaBoardPath, type DashboardArea } from "@langwatch/analytics-client";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import type {
  DashboardHomeProduct,
  DashboardProject,
  DashboardScope,
} from "@langwatch/dashboard-contract";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { isPersonalProject, personalProjectOf } from "../../../model/analytics-personal-project.ts";
import { dashboardsPath, organizationBoardPath } from "../model/boards.ts";
import { dashboardCreated, dashboardDeleted } from "../model/dashboard-usage-events.ts";
import type { LibraryBoard } from "../model/organization-library.ts";
import { useBoardFromTemplate } from "./use-board-from-template.ts";
import { useStoreProject } from "./use-store-project.ts";

/** What the New dashboard dialog asks Create to store. */
export type NewBoardChoices = {
  name: string;
  scope: DashboardScope;
  homeProduct: DashboardHomeProduct;
  /** The project picked under Project; the store project when unset. */
  project?: DashboardProject;
  /**
   * The area whose "+" made it, whose address it opens at (ADR-003, Revisions R4); unset, the
   * library's, at `/dashboards/<id>`.
   */
  openIn?: DashboardArea;
};

/**
 * Create stores the board in one write, then opens it (ADR-003, decision 6); a personal project's
 * at its own address, since only the address names it. `isStarredWhenStored`: the library's
 * dialog stars it in that write. False when nothing was stored, the failure already reported.
 */
export function useLibraryCreate({ isStarredWhenStored = false } = {}) {
  const host = useAnalyticsHost();
  const analytics = useUiAnalytics();
  const utils = analyticsApi.useUtils();
  const { storeProject } = useStoreProject();
  const scopeGraph = analyticsApi.organization.getScopeGraph.useQuery({});
  const [isCreating, setIsCreating] = useState(false);

  const createBoard = async ({
    name,
    scope,
    homeProduct,
    project = storeProject,
    openIn,
  }: NewBoardChoices): Promise<boolean> => {
    if (!project) return false;
    setIsCreating(true);
    const made = {
      projectId: project.id,
      name,
      homeProduct,
      ...(isStarredWhenStored ? { starred: true } : {}),
    };
    try {
      // Another scope also asks analytics:update, so a seat refused it is refused before a write.
      const created =
        scope === "PROJECT"
          ? await utils.client.boards.create.mutate(made)
          : await utils.client.boards.createAtScope.mutate({ ...made, scope });
      analytics.track(dashboardCreated({ createdFrom: "blank" }));
      // Re-read before it opens, so every sidebar and the library list it at once.
      await Promise.all([
        utils.boards.listInOrganization.invalidate({ organizationId: host.organizationId() ?? "" }),
        utils.boards.getAll.invalidate({ projectId: project.id }),
        utils.boards.listStarred.invalidate({ projectId: project.id }),
      ]);
      const graph = scopeGraph.data ?? [];
      const inView = host.project();
      const isPersonalInView = inView?.isPersonal === true && inView.id === project.id;
      host.navigate(
        newBoardPath({
          openIn,
          dashboardId: created.id,
          project,
          isPersonal: isPersonalInView || isPersonalProject({ graph, projectId: project.id }),
          inViewId: inView?.id,
        }),
      );
      return true;
    } catch (error: unknown) {
      host.failed({ error, fallbackTitle: "Couldn't create the dashboard" });
      return false;
    } finally {
      setIsCreating(false);
    }
  };

  const myPersonalProjectId =
    scopeGraph.data &&
    personalProjectOf({
      graph: scopeGraph.data,
      organizationId: host.organizationId(),
      userId: host.userId(),
    });
  /**
   * Whether a project is the member's own personal one, where a Coding agents board never picked
   * reads their coding agents; undefined until the graph answers, as the board itself says.
   */
  const isMyPersonalProject = (projectId: string): boolean | undefined =>
    myPersonalProjectId === void 0 ? void 0 : myPersonalProjectId === projectId;

  return { createBoard, isCreating, isMyPersonalProject };
}

/**
 * Where a new board opens: a product's own area's address, Coding agents' too, whatever project
 * stores it (ADR-003, Revisions R4); else a personal project's at its own address, since only the
 * address names it; in LLM Ops the project's while it is in view; from the library `/dashboards`.
 */
function newBoardPath({
  openIn,
  dashboardId,
  project,
  isPersonal,
  inViewId,
}: {
  openIn: DashboardArea | undefined;
  dashboardId: string;
  project: DashboardProject;
  isPersonal: boolean;
  inViewId: string | undefined;
}): string {
  const atProject = dashboardsPath({ projectSlug: project.slug, dashboardId });
  if (openIn === "me" || openIn === "gateway" || openIn === "governance") {
    return areaBoardPath({ area: openIn, dashboardId });
  }
  if (isPersonal) return atProject;
  if (openIn === "llm-ops") {
    return project.id === inViewId ? atProject : organizationBoardPath({ dashboardId });
  }
  if (openIn === void 0) return organizationBoardPath({ dashboardId });
  return areaBoardPath({ area: openIn, dashboardId });
}

/** Copies a board and its widgets into the store project, keeping its scope, and opens it. */
export function useLibraryDuplicate() {
  const { storeProject, namesInStore } = useStoreProject();
  const fromTemplate = useBoardFromTemplate({ atOrganization: true, storeProject });

  const duplicateBoard = (board: LibraryBoard) => {
    if (!board.openProject) return;
    const readFrom = board.openProject.id;
    void fromTemplate.duplicateBoard({ board, existingNames: namesInStore, readFrom });
  };

  return { duplicateBoard };
}

export function useLibraryDelete() {
  const host = useAnalyticsHost();
  const analytics = useUiAnalytics();
  const utils = analyticsApi.useUtils();
  const organizationId = host.organizationId() ?? "";
  const remove = analyticsApi.boards.delete.useMutation();

  const deleteBoard = ({ board, onDeleted }: { board: LibraryBoard; onDeleted: () => void }) => {
    if (!board.project) return;
    const projectId = board.project.id;
    remove.mutate(
      { projectId, dashboardId: board.id },
      {
        onSuccess: (deleted) => {
          utils.boards.listInOrganization.setData({ organizationId }, (rows) =>
            rows?.filter((row) => row.id !== deleted.id),
          );
          analytics.track(dashboardDeleted());
          host.succeeded({ title: `"${board.name}" deleted` });
          // Keyed per project, with or without the Organization boards, so these are re-read.
          void utils.boards.getAll.invalidate({ projectId });
          void utils.boards.listStarred.invalidate({ projectId });
          // The plan limit counts dashboards, so a delete frees an allowance.
          void utils.licenseEnforcement.checkLimit.invalidate();
          onDeleted();
        },
        onError: (error) => host.failed({ error, fallbackTitle: "Couldn't delete the dashboard" }),
      },
    );
  };

  return { deleteBoard, isDeleting: remove.isPending };
}
