/**
 * What a copy of a board is made with, read before anything is written: the project that keeps it,
 * and that the copier may name every project its widgets do, so a refused copy leaves nothing.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { BoardTemplateWidget } from "@langwatch/analytics-catalogue";
import { LangWatchQLProjectNotFoundError } from "@langwatch/analytics-contract";
import {
  DashboardDataFromRefusedError,
  type DashboardDataFrom,
  type DashboardProduct,
  type DashboardProject,
  type DashboardScope,
} from "@langwatch/dashboard-contract";

import type { analyticsApi } from "../../../behavior/analytics-api.ts";
import type { AnalyticsHostApi } from "../../../model/analytics-host.ts";
import { personalProjectOf } from "../../../model/analytics-personal-project.ts";
import { isCombinedProject } from "../../dashboard-widget/model/query-projects.ts";
import {
  type CopyHold,
  copyScope,
  keepShownSource,
  neverPickedReads,
  type ShownSource,
  shownSource,
} from "../model/board-copy.ts";
import { type CopiedDataFrom, copiedDataFrom } from "../model/board-data-from.ts";
import { withoutNamedProjects } from "../model/board-widgets.ts";

export type BoardsClient = ReturnType<typeof analyticsApi.useUtils>["client"];

/** The project a new board is stored in. */
export type KeepingProject = Pick<DashboardProject, "id" | "slug">;

/** What a copy takes from its source as stored now. */
export type Copied = CopiedDataFrom & {
  scope: DashboardScope;
  /** The product a copy keeps. */
  homeProduct: DashboardProduct | undefined;
  keptIn: KeepingProject;
  /** What a source never picked reads where it is shown, on a copy stored in another project. */
  shown?: ShownSource;
  /** "Duplicate with my data": the projects its queries name are dropped, so all read mine. */
  dropsNamedProjects?: boolean;
};

/** What a new board is made with; an unset product or Data from is left to the server. */
export type Making = Pick<Copied, "scope" | "keptIn"> & {
  homeProduct?: DashboardProduct | undefined;
  dataFrom?: DashboardDataFrom | undefined;
  widgets: readonly BoardTemplateWidget[];
};

/** A Coding agents copy that can't be kept, since my personal project can't be used. */
export class CopyHeldError extends Error {
  constructor(readonly hold: CopyHold) {
    super(`copy held: ${hold}`);
    this.name = "CopyHeldError";
  }
}

/**
 * Where a copy is kept: a Coding agents one in my own personal project, as Create keeps it, and
 * never in a team's instead; any other in the project given.
 * @throws {CopyHeldError} when my personal project can't be read, or is not there to use.
 */
export async function copyKeptIn({
  client,
  host,
  homeProduct,
  project,
}: {
  client: BoardsClient;
  host: AnalyticsHostApi;
  homeProduct: DashboardProduct | undefined;
  project: KeepingProject;
}): Promise<KeepingProject> {
  if (homeProduct !== "me") return project;
  const organizationId = host.organizationId() ?? "";
  const [graph, candidates] = await Promise.all([
    client.organization.getScopeGraph.query({}),
    client.boards.storeProjects.query({ organizationId }),
  ]).catch(() => {
    throw new CopyHeldError("failed");
  });
  const personalId = personalProjectOf({ graph, organizationId, userId: host.userId() });
  const mine = candidates.find(({ id }) => id === personalId);
  if (!mine) throw new CopyHeldError("none");
  return mine;
}

/**
 * What a duplicate takes from its source, read as stored now: a listed row may be old, and a star
 * row lists no Data from and no product. A switched copy is Only me: to anyone else it would open
 * unreadable.
 */
export async function readCopied({
  client,
  host,
  dashboardId,
  readFrom,
  project,
  atOrganization,
}: {
  client: BoardsClient;
  host: AnalyticsHostApi;
  dashboardId: string;
  readFrom: string;
  /** Keeps the copy, but for a Coding agents one. */
  project: KeepingProject;
  atOrganization: boolean;
}): Promise<Copied> {
  const stored = await client.boards.getById.query({ projectId: readFrom, dashboardId });
  const { homeProduct } = stored;
  const keptIn = await copyKeptIn({ client, host, homeProduct, project });
  const userId = host.userId();
  const read = copiedDataFrom({ dataFrom: stored.dataFrom, userId });
  const kept = copyScope({ source: stored, atOrganization, storedIn: keptIn.id });
  const scope = read.isSwitched ? "PRIVATE" : kept;
  const copied = { ...read, homeProduct, keptIn, scope } as const;
  const shownIn = neverPickedReads({ source: stored, shownIn: readFrom });
  if (read.dataFrom || shownIn === void 0 || shownIn === keptIn.id) return copied;
  const graph = await client.organization.getScopeGraph.query({});
  const organizationId = host.organizationId();
  const personalProjectId = personalProjectOf({ graph, organizationId, userId });
  return { ...copied, shown: shownSource({ projectId: shownIn, personalProjectId, userId }) };
}

/**
 * What a copy is made with. Its queries keep the projects they name, so one the copier can't read
 * fails the copy instead of reading something else.
 */
export function copyMaking({
  stored,
  copied: { scope, homeProduct, keptIn, shown, dataFrom, dropsNamedProjects },
}: {
  stored: readonly BoardTemplateWidget[];
  copied: Copied;
}): Making {
  const making = { scope, homeProduct, keptIn };
  if (shown) return { ...making, ...keepShownSource({ widgets: stored, shown, homeProduct }) };
  const widgets = dropsNamedProjects ? withoutNamedProjects(stored) : stored;
  return { ...making, widgets, dataFrom };
}

/**
 * Refuses, as saving each widget would, a copy naming a project the copier can't read or one that
 * combines others: asked before the board is made, which not everyone may delete again.
 * @throws {LangWatchQLProjectNotFoundError} for a project the copier can't read.
 * @throws {DashboardDataFromRefusedError} for a combined project.
 */
export async function assertNamesReadable({
  client,
  making: { widgets, keptIn },
}: {
  client: BoardsClient;
  making: Making;
}): Promise<void> {
  const queries = widgets.flatMap(({ definition }) => definition.queries);
  const named = new Set(queries.flatMap(({ projects }) => projects ?? []));
  if (named.size === 0) return;
  const { projects } = await client.analytics.lwql.readableProjects.query({
    projectId: keptIn.id,
  });
  const readable = projects.filter(({ id }) => named.has(id));
  if (readable.length < named.size) throw new LangWatchQLProjectNotFoundError();
  if (readable.some(isCombinedProject)) throw new DashboardDataFromRefusedError("aggregate");
}
