/**
 * What a board's widgets read where they name no project (ADR-004): the Data from saved with it,
 * for this reader, and the share warning on a board reading my own coding agents.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { DashboardDataFrom, DashboardScope } from "@langwatch/dashboard-contract";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { personalProjectOf } from "../../../model/analytics-personal-project.ts";
import {
  boardReadSource,
  dataFromReading,
  legacyDataFrom,
  readsYourProjects,
  sharingWarns,
} from "../model/board-data-from.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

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
 * The projects I read and my own personal project, each read only where the widgets read them. A
 * failure counts only where the widgets would read what failed.
 */
function useMyOwnData({
  board,
  source,
  userId,
  organizationId,
}: {
  board: SavedBoard;
  source: DashboardDataFrom | undefined;
  userId: string | undefined;
  organizationId: string;
}) {
  const readsAll = readsYourProjects(source);
  const sources = analyticsApi.boards.dataFromSources.useQuery(
    { organizationId },
    { enabled: readsAll && organizationId !== "" },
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

/** My own personal project, as every screen names it. */
const YOUR_CODING_AGENTS = "Your coding agents";

/**
 * What the board's widgets that name no project read for this reader, and the projects a card can
 * name before any list answers. `readsOrganization`: a Gateway or Governance board in the
 * organization area, reading my projects even where no Data from was saved.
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
  const inView = host.project();
  const source = boardReadSource({ board, readsOrganization });
  const mine = useMyOwnData({
    board,
    source,
    userId,
    organizationId: host.organizationId() ?? "",
  });
  const { personalProjectId } = mine;
  const known = [
    ...(personalProjectId ? [{ id: personalProjectId, name: YOUR_CODING_AGENTS }] : []),
    ...(inView ? [{ id: inView.id, name: inView.name }] : []),
  ];

  return {
    /** The one source the board reads; undefined where no single source is it. */
    current:
      source ??
      legacyDataFrom({
        homeProduct: board.homeProduct,
        projectId: inView?.id,
        boardProjectId: board.projectId,
        personalProjectId,
        userId,
      }),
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
    /** My coding agents and the project in view, named without asking the server. */
    known,
    /** Reads again what the board's reading failed on. */
    retry: mine.retry,
  };
}

/**
 * Sharing a board that reads my own coding agents waits for an answer: Cancel keeps it as it is,
 * "Share anyway" shares it as asked. Any other share goes straight through.
 */
export function useShareDataWarning({
  dataFrom,
  pickScope,
}: {
  /** What the board reads: {@link useBoardDataFrom}'s `current`. */
  dataFrom: DashboardDataFrom | undefined;
  pickScope: (to: DashboardScope) => void;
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
    shareAnyway: () => {
      setAsked(void 0);
      if (asked) pickScope(asked);
    },
  };
}
