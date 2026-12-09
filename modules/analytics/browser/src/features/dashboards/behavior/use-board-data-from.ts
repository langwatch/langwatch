/**
 * A board's Data from (ADR-003, decision 5): its header's words, what its widgets read, and the
 * picker's change, shown only once stored, so a refused one changes nothing. Failures travel raw.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { DashboardDataFrom, DashboardScope } from "@langwatch/dashboard-contract";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useReadableProjects } from "../../../behavior/use-readable-projects.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { personalProjectOf } from "../../../model/analytics-personal-project.ts";
import {
  dataFromKey,
  dataFromLabel,
  dataFromReading,
  legacyDataFrom,
  sharingWarns,
} from "../model/board-data-from.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/** What a board whose Data from was never picked says it reads, as its header said before. */
function legacyLabel({ board, projectName }: { board: SavedBoard; projectName: string }): string {
  if (board.homeProduct === "gateway" || board.homeProduct === "governance") {
    return "All data you can read";
  }
  return projectName;
}

/**
 * Whose personal project the board needs: mine, where its widgets read my coding agents, or
 * where the open picker ticks a Coding agents board never picked. Nothing else reads it.
 */
function needsPersonalProject({
  board,
  userId,
  isOpen,
}: {
  board: SavedBoard;
  userId: string | undefined;
  isOpen: boolean;
}): boolean {
  const { dataFrom } = board;
  if (dataFrom) return dataFrom.kind === "coding-agents" && dataFrom.userId === userId;
  return isOpen && board.homeProduct === "me";
}

/**
 * Opening a board reads nothing new: what may be picked is read when the picker opens, a picked
 * project is named from the projects the widget cards already read, and the reader's personal
 * project only where {@link needsPersonalProject} says.
 */
export function useBoardDataFrom({ board }: { board: SavedBoard }) {
  const host = useAnalyticsHost();
  const userId = host.userId();
  const organizationId = host.organizationId() ?? "";
  const inView = host.project();
  const utils = analyticsApi.useUtils();
  const [isOpen, setOpen] = useState(false);
  const stored = board.dataFrom ?? void 0;
  const sources = analyticsApi.boards.dataFromSources.useQuery(
    { organizationId },
    { enabled: isOpen && organizationId !== "" },
  );
  const readable = useReadableProjects({
    projectId: stored?.kind === "project" ? (inView?.id ?? "") : "",
  });
  const graph = analyticsApi.organization.getScopeGraph.useQuery(
    {},
    { enabled: needsPersonalProject({ board, userId, isOpen }) },
  );
  const set = analyticsApi.boards.setDataFrom.useMutation();

  const personalProjectId =
    graph.data === void 0
      ? void 0
      : personalProjectOf({ graph: graph.data, organizationId, userId });
  // The project in view names itself before any list answers.
  const projects = [...(sources.data?.projects ?? []), ...readable, ...(inView ? [inView] : [])];
  const current =
    stored ??
    legacyDataFrom({
      homeProduct: board.homeProduct,
      projectId: inView?.id,
      personalProjectId,
      userId,
    });
  const label = stored
    ? dataFromLabel({ dataFrom: stored, userId, projects })
    : legacyLabel({ board, projectName: inView?.name ?? "" });

  const pick = async (dataFrom: DashboardDataFrom) => {
    setOpen(false);
    if (stored && dataFromKey(stored) === dataFromKey(dataFrom)) return;
    try {
      await set.mutateAsync({ projectId: board.projectId, dashboardId: board.id, dataFrom });
      await utils.boards.getAll.invalidate();
      host.succeeded({ title: `Data from ${dataFromLabel({ dataFrom, userId, projects })}` });
    } catch (error) {
      host.failed({ error, fallbackTitle: "The Data from change was not saved" });
    }
  };

  return {
    /** The words after "Data from". */
    label,
    /** The source the board reads; undefined where no single choice is what it reads. */
    current,
    currentKey: current && dataFromKey(current),
    /** What the reader may pick; undefined until it answers. */
    sources: sources.data,
    /** What the widgets read for this reader; undefined on a board that reads as before. */
    reading: stored && dataFromReading({ dataFrom: stored, userId, personalProjectId }),
    lastUsedProjectId: inView?.id,
    userId: userId ?? "",
    isOpen,
    setOpen,
    isSaving: set.isPending,
    pick: (dataFrom: DashboardDataFrom) => void pick(dataFrom),
  };
}

/**
 * Sharing a board that reads my own coding agents waits for an answer to the warning: Cancel
 * keeps it as it is, "Change data" opens Data from instead, "Share anyway" shares it as asked.
 * Any other share goes straight through.
 */
export function useShareDataWarning({
  board,
  pickScope,
  onChangeData,
}: {
  board: Pick<SavedBoard, "dataFrom">;
  pickScope: (to: DashboardScope) => void;
  onChangeData: () => void;
}) {
  const host = useAnalyticsHost();
  const [asked, setAsked] = useState<DashboardScope>();
  return {
    /** The scope waiting for an answer; undefined while nothing is asked. */
    asked,
    pickScope: (to: DashboardScope) => {
      if (sharingWarns({ dataFrom: board.dataFrom, userId: host.userId(), to })) {
        setAsked(to);
        return;
      }
      pickScope(to);
    },
    cancel: () => setAsked(void 0),
    changeData: () => {
      setAsked(void 0);
      onChangeData();
    },
    shareAnyway: () => {
      setAsked(void 0);
      if (asked) pickScope(asked);
    },
  };
}
