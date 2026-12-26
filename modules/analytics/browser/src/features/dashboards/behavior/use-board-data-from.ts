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
  boardReadSource,
  dataFromKey,
  dataFromLabel,
  dataFromReading,
  legacyDataFrom,
  readsYourProjects,
  sharingWarns,
} from "../model/board-data-from.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/** What a board never picked says it reads where no single source is it, as it said before. */
function legacyLabel({ board, projectName }: { board: SavedBoard; projectName: string }): string {
  if (board.homeProduct === "gateway" || board.homeProduct === "governance") {
    return "All data you can read";
  }
  return board.homeProduct === "me" ? "Your coding agents" : projectName;
}

/**
 * Whether the board needs my personal project: where its widgets read my coding agents or all my
 * projects, or on a Coding agents board never picked, which reads them. The host has read it.
 */
function needsPersonalProject({
  board,
  source,
  userId,
}: {
  board: SavedBoard;
  source: DashboardDataFrom | undefined;
  userId: string | undefined;
}): boolean {
  if (readsYourProjects(source)) return true;
  if (source) return source.kind === "coding-agents" && source.userId === userId;
  return board.homeProduct === "me";
}

/**
 * What I may pick and my own personal project, each read only where needed: the sources when
 * the picker opens or where the widgets read my projects. A failure counts only where the widgets
 * would read what failed; the picker's own does not.
 */
function useMyOwnData({
  board,
  source,
  userId,
  organizationId,
  isOpen,
}: {
  board: SavedBoard;
  source: DashboardDataFrom | undefined;
  userId: string | undefined;
  organizationId: string;
  isOpen: boolean;
}) {
  const readsAll = readsYourProjects(source);
  const sources = analyticsApi.boards.dataFromSources.useQuery(
    { organizationId },
    { enabled: (isOpen || readsAll) && organizationId !== "" },
  );
  const graph = analyticsApi.organization.getScopeGraph.useQuery(
    {},
    { enabled: needsPersonalProject({ board, source, userId }) },
  );
  const failedSources = readsAll && sources.isError;
  return {
    sources: sources.data,
    personalProjectId:
      graph.data && personalProjectOf({ graph: graph.data, organizationId, userId }),
    hasFailed: graph.isError || failedSources,
    retry: () => {
      if (graph.isError) void graph.refetch();
      if (failedSources) void sources.refetch();
    },
  };
}

/**
 * Reads nothing new: a picked project is named from the cards' projects, my personal project from
 * the host's graph, the rest is {@link useMyOwnData}'s. `readsOrganization`: a Gateway or
 * Governance board in the organization area, reading my projects even with no Data from picked.
 */
export function useBoardDataFrom({
  board,
  readsOrganization,
}: {
  board: SavedBoard;
  readsOrganization: boolean;
}) {
  const host = useAnalyticsHost();
  const userId = host.userId();
  const organizationId = host.organizationId() ?? "";
  const inView = host.project();
  const utils = analyticsApi.useUtils();
  const [isOpen, setOpen] = useState(false);
  const stored = board.dataFrom ?? void 0;
  const source = boardReadSource({ dataFrom: board.dataFrom, readsOrganization });
  const mine = useMyOwnData({ board, source, userId, organizationId, isOpen });
  const readable = useReadableProjects({
    projectId: stored?.kind === "project" ? (inView?.id ?? "") : "",
  });
  const set = analyticsApi.boards.setDataFrom.useMutation();
  const { personalProjectId } = mine;
  // The project in view names itself before any list answers.
  const projects = [...(mine.sources?.projects ?? []), ...readable, ...(inView ? [inView] : [])];
  const current =
    stored ??
    legacyDataFrom({
      homeProduct: board.homeProduct,
      projectId: inView?.id,
      boardProjectId: board.projectId,
      personalProjectId,
      userId,
    });
  const label = current
    ? dataFromLabel({ dataFrom: current, userId, projects })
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
    sources: mine.sources,
    /** What the widgets read for this reader; undefined on a board that reads as before. */
    reading:
      source &&
      dataFromReading({
        dataFrom: source,
        aggregateName: board.dataFromAggregateName,
        userId,
        personalProjectId,
        readableProjectIds: mine.sources?.projects.map(({ id }) => id),
        hasFailed: mine.hasFailed,
      }),
    /** Reads again what the board's reading failed on. */
    retry: mine.retry,
    lastUsedProjectId: inView?.id,
    userId: userId ?? "",
    isOpen,
    setOpen,
    isSaving: set.isPending,
    pick: (dataFrom: DashboardDataFrom) => void pick(dataFrom),
  };
}

/**
 * Sharing a board that reads my own coding agents, picked or never picked, waits for an answer:
 * Cancel keeps it as it is, "Change data" opens Data from instead, "Share anyway" shares it as
 * asked. Any other share goes straight through.
 */
export function useShareDataWarning({
  dataFrom,
  pickScope,
  onChangeData,
}: {
  /** What the board reads: {@link useBoardDataFrom}'s `current`. */
  dataFrom: DashboardDataFrom | undefined;
  pickScope: (to: DashboardScope) => void;
  onChangeData: () => void;
}) {
  const host = useAnalyticsHost();
  const [asked, setAsked] = useState<DashboardScope>();
  return {
    /** The scope waiting for an answer; undefined while nothing is asked. */
    asked,
    pickScope: (to: DashboardScope) => {
      if (sharingWarns({ dataFrom, userId: host.userId(), to })) {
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
