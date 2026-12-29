/**
 * A board's create, duplicate, delete and move over `boards.*`, from the library or a product
 * sidebar. A new board or copy is stored in the store project (`use-store-project.ts`); a delete
 * goes to the board's own project. Failures travel raw to the host (#5984). ADR-002.
 */

import { areaBoardPath, type DashboardArea } from "@langwatch/analytics-client";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import type {
  DashboardHomeProduct,
  DashboardProduct,
  DashboardProject,
  DashboardScope,
} from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { isPersonalProject, personalProjectOf } from "../../../model/analytics-personal-project.ts";
import { dashboardsPath, organizationBoardPath } from "../model/boards.ts";
import { dashboardCreated, dashboardDeleted } from "../model/dashboard-usage-events.ts";
import { HOME_PRODUCT_LABELS, type LibraryBoard } from "../model/organization-library.ts";
import { refreshBoardLists } from "./refresh-board-lists.ts";
import { useBoardFromTemplate } from "./use-board-from-template.ts";
import { useStoreProject } from "./use-store-project.ts";

/** What the New dashboard dialog asks Create to store. */
export type NewBoardChoices = {
  name: string;
  scope: DashboardScope;
  /** The product it is made in; null at the top of Dashboards. */
  homeProduct: DashboardProduct;
  /** The project it belongs to; unset, the store project keeps it. */
  project?: DashboardProject;
  /**
   * The area whose "+" made it, whose address it opens at (ADR-003, Revisions R4); unset, the
   * library's, at `/dashboards/<id>`.
   */
  openIn?: DashboardArea;
};

/** My own personal project, where Coding agents keeps its boards, as far as its read got. */
export type PersonalProjectRead =
  | Readonly<{ kind: "finding" }>
  | Readonly<{ kind: "failed"; onRetry: () => void }>
  | Readonly<{ kind: "known"; projectId: string | null }>;

/**
 * Create stores the board in one write, then opens it (ADR-003, decision 6). One in a personal
 * project opens at that project's address, the only one naming it; not one with no product, which
 * the project only stores. False when nothing was stored, the failure already reported.
 */
export function useLibraryCreate() {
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
    const made = { projectId: project.id, name, homeProduct };
    try {
      // Another scope also asks analytics:update, so a seat refused it is refused before a write.
      const created =
        scope === "PROJECT"
          ? await utils.client.boards.create.mutate(made)
          : await utils.client.boards.createAtScope.mutate({ ...made, scope });
      analytics.track(dashboardCreated({ createdFrom: "blank" }));
      // Re-read before it opens, so every sidebar and the library list it at once.
      await refreshBoardLists({ utils, projectId: project.id });
      const graph = scopeGraph.data ?? [];
      const inView = host.project();
      const isPersonalInView = inView?.isPersonal === true && inView.id === project.id;
      host.navigate(
        newBoardPath({
          openIn,
          dashboardId: created.id,
          project,
          isPersonal:
            homeProduct !== null &&
            (isPersonalInView || isPersonalProject({ graph, projectId: project.id })),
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

  const readPersonalProject = (): PersonalProjectRead => {
    const userId = host.userId();
    if (scopeGraph.data && userId !== void 0) {
      const organizationId = host.organizationId();
      const graph = scopeGraph.data;
      return { kind: "known", projectId: personalProjectOf({ graph, organizationId, userId }) };
    }
    const hasFailed = scopeGraph.isError && !scopeGraph.isFetching;
    if (!hasFailed) return { kind: "finding" };
    return { kind: "failed", onRetry: () => void scopeGraph.refetch() };
  };

  return { createBoard, isCreating, personalProject: readPersonalProject() };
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

/**
 * Copies a board into the store project, a Coding agents one into my personal project, and opens
 * it; Only me when that is not its own project.
 */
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

/** Deletes a board from the library, freeing a plan allowance; shows why when refused. */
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

/** Long enough to read the toast and reach Open; the toast holds while hovered. */
const MOVED_TOAST_MS = 8_000;

/** Gives a library board another home product (ADR-003, R11), then offers to open it. */
export function useLibraryMove() {
  const host = useAnalyticsHost();
  const utils = analyticsApi.useUtils();
  const organizationId = host.organizationId() ?? "";
  const move = analyticsApi.boards.move.useMutation();

  /** Gives the board another home, so that product's sidebar lists it; true once it moved. */
  const moveBoard = async ({
    board,
    homeProduct,
  }: {
    board: LibraryBoard;
    homeProduct: DashboardHomeProduct;
  }) => {
    // Asked in the owning project, as a rename is; Move is disabled without one (no edit grant).
    if (!board.project) return false;
    const input = { projectId: board.project.id, dashboardId: board.id, homeProduct };
    const moved = await move.mutateAsync(input).catch((error: unknown) => {
      host.failed({ error, fallbackTitle: "Couldn't move the dashboard" });
      return void 0;
    });
    if (!moved) return false;
    // The answer is the library's row; every project's lists are re-read for each sidebar.
    utils.boards.listInOrganization.setData({ organizationId }, (rows) =>
      rows?.map((row) => (row.id === moved.id ? moved : row)),
    );
    void Promise.all([utils.boards.getAll.invalidate(), utils.boards.listStarred.invalidate()]);
    const href = organizationBoardPath({ dashboardId: board.id });
    toaster.create({
      title: `Moved "${board.name}" to ${HOME_PRODUCT_LABELS[homeProduct]}`,
      type: "success",
      duration: MOVED_TOAST_MS,
      action: { label: "Open", onClick: () => host.navigate(href) },
    });
    return true;
  };

  return { moveBoard, isMoving: move.isPending };
}
