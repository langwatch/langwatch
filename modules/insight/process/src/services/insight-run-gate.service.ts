/**
 * Whether a daily run may start, asked when it starts and never from stored state; it acts as
 * the person, so someone who lost their access since it was asked for gets no run. ORDER IS THE
 * CONTRACT: the project, the flag, the person, their access, a confirmed member (ADR-220), board.
 */

import { curatedBoardDefinitionById, templateWidgetId } from "@langwatch/analytics-catalogue";
import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { Board, DashboardHomeProduct } from "@langwatch/dashboard-contract";
import { HandledError } from "@langwatch/handled-error";
import type { InsightRunBoard, InsightRunSkipReason } from "@langwatch/insight-contract";
import { isEmailUnconfigured, type NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { isAggregateProjectKind, type ProjectApi } from "@langwatch/project-contract";
import type { UserApi } from "@langwatch/user-contract";

import { pointerName } from "../rules/insight-daily-run.rules.ts";
import type { InsightRolloutService } from "./insight-rollout.service.ts";

/** What reading a board needs to be allowed: the permission its screen asks for. */
const BOARD_READ_PERMISSION = "analytics:view";
/** What asking Langy needs: each run is a turn paid for in LLM calls. */
const LANGY_ASK_PERMISSION = "langy:create";

type Viewer = Readonly<{ userId: string }>;

/** A widget's stored query as a run needs it: the statement and what it is run with. */
export type RunWidgetQuery = Readonly<
  Pick<DashboardWidgetQuery, "sql" | "parameters" | "sources" | "projects">
>;

type RunBoardWidget = Readonly<{
  id: string;
  name: string;
  definition: Readonly<{ queries: readonly RunWidgetQuery[] }>;
  dashboardId: string | null;
  gridColumn: number;
  gridRow: number;
}>;

/** What decides where a stored board's widgets read. */
type BoardSource = Pick<Board, "homeProduct" | "dataFrom">;

/**
 * The dashboard module's two reads a run makes. Each names the board and the person, so the
 * dashboard module's own scope rules answer both: an Only me board is its author's alone.
 */
type RunBoardReader = {
  assertDashboardWidgetsEnabled(input: { projectId: string }): Promise<void>;
  getBoard(input: {
    projectId: string;
    dashboardId: string;
    viewer: Viewer;
  }): Promise<Pick<Board, "id" | "name"> & BoardSource>;
  listDashboardWidgets(input: {
    projectId: string;
    dashboardId: string;
    viewer: Viewer;
  }): Promise<readonly RunBoardWidget[]>;
};

type BoardRead =
  | Readonly<{
      ok: true;
      /** The board as it is now, its name as a pointer keeps it. */
      board: { id: string; name: string };
      /** The widgets on it, in reading order, each with its stored queries. Never empty. */
      widgets: readonly { id: string; name: string; queries: readonly RunWidgetQuery[] }[];
      /** Whether the board reads the run's project alone; false whenever that is not certain. */
      readsOwnProjectOnly: boolean;
    }>
  | Readonly<{ ok: false; reason: InsightRunSkipReason }>;

export type RunGateResult =
  | (Extract<BoardRead, { ok: true }> &
      Readonly<{
        /** Whether the project ever took a trace: one that never did is not set up yet. */
        hasReceivedTraces: boolean;
      }>)
  | Extract<BoardRead, { ok: false }>;

type InsightRunGateMembers = Readonly<{
  rollout: Pick<InsightRolloutService, "isEnabled">;
  projects: Pick<ProjectApi, "findById" | "findOrganizationId">;
  users: Pick<UserApi, "findById">;
  authz: Pick<AuthzApi, "hasProjectPermission">;
  dashboards: RunBoardReader;
  organizations: Pick<OrganizationApi, "holdsConfirmedMember">;
  mail: Pick<NotificationService, "getMailDelivery">;
}>;

/**
 * The dashboard module's refusals that end a run. A board the person may not see is refused as
 * `dashboard_not_found`, like one that never existed, so the reason tells them apart from none.
 * `board_unreadable`: dashboards or custom charts are off, or the catalogue no longer offers it.
 */
const BOARD_REFUSALS: Readonly<Record<string, InsightRunSkipReason>> = {
  dashboard_not_found: "board_deleted",
  dashboards_not_enabled: "board_unreadable",
  custom_chart_playground_not_enabled: "board_unreadable",
};

function skipped(reason: InsightRunSkipReason): Extract<BoardRead, { ok: false }> {
  return { ok: false, reason };
}

function inReadingOrder(a: RunBoardWidget, b: RunBoardWidget): number {
  return a.gridRow - b.gridRow || a.gridColumn - b.gridColumn || a.id.localeCompare(b.id);
}

/** The homes whose boards read the project they are open in, unless a Data from was saved. */
const OWN_PROJECT_HOMES: readonly DashboardHomeProduct[] = ["llm-ops", "me"];

/**
 * Whether a stored board reads `projectId` alone, as its screen decides it: the Data from saved,
 * else its home's default. A board with no product may read any project, so it never does.
 * @see modules/analytics/browser/src/features/dashboards/model/board-data-from.ts
 */
function boardReadsOnly({
  projectId,
  board: { homeProduct, dataFrom },
}: {
  projectId: string;
  board: BoardSource;
}): boolean {
  if (!dataFrom) return homeProduct !== null && OWN_PROJECT_HOMES.includes(homeProduct);
  return dataFrom.kind === "project" && dataFrom.projectId === projectId;
}

/** The board and its widgets in reading order, each with its queries; a bare board is skipped. */
function readBoardWith({
  board,
  onBoard,
  readsOwnProjectOnly,
}: {
  board: { id: string; name: string };
  onBoard: readonly RunBoardWidget[];
  readsOwnProjectOnly: boolean;
}): BoardRead {
  const widgets = onBoard.toSorted(inReadingOrder).map(({ id, name, definition }) => ({
    id,
    name: pointerName({ name, fallback: id }),
    queries: definition.queries.map(({ sql, parameters, sources, projects }) => ({
      sql,
      parameters,
      sources,
      projects,
    })),
  }));
  if (widgets.length === 0) return skipped("board_empty");
  return {
    ok: true,
    board: { id: board.id, name: pointerName({ name: board.name, fallback: board.id }) },
    widgets,
    readsOwnProjectOnly,
  };
}

/**
 * A From LangWatch board, read from the catalogue. One no longer offered is unreadable, not
 * deleted: a renamed or retired template turns the schedule off only after the skipped days.
 */
function templateBoardOf({ templateId }: { templateId: string }): BoardRead {
  const curated = curatedBoardDefinitionById(templateId);
  if (!curated) return skipped("board_unreadable");
  const onBoard = curated.widgets.map(({ key, name, definition, layout }) => ({
    id: templateWidgetId({ templateId, key }),
    name,
    definition,
    dashboardId: null,
    gridColumn: layout.gridColumn,
    gridRow: layout.gridRow,
  }));
  return readBoardWith({
    board: { id: templateId, name: curated.name },
    onBoard,
    // A template has no Data from: its screen reads the project it is open in.
    readsOwnProjectOnly: true,
  });
}

export class InsightRunGateService {
  private constructor(private readonly members: InsightRunGateMembers) {}

  static create(members: InsightRunGateMembers): InsightRunGateService {
    return new InsightRunGateService(members);
  }

  async check({
    projectId,
    userId,
    board,
  }: {
    projectId: string;
    userId: string;
    board: InsightRunBoard;
  }): Promise<RunGateResult> {
    const project = await this.members.projects.findById(projectId);
    if (!project || project.archivedAt !== null || isAggregateProjectKind(project.kind)) {
      return skipped("project_unavailable");
    }
    const refusal = await this.refusalOf({ projectId, userId });
    if (refusal) return skipped(refusal);
    try {
      const read =
        board.kind === "template"
          ? await this.readTemplateBoard({ projectId, templateId: board.id })
          : await this.readBoard({ projectId, dashboardId: board.id, viewer: { userId } });
      return read.ok ? { ...read, hasReceivedTraces: project.firstMessage } : read;
    } catch (error) {
      const reason = BOARD_REFUSALS[HandledError.isHandled(error) ? error.code : ""];
      if (!reason) throw error;
      return skipped(reason);
    }
  }

  /** Why this person gets no run in a project that takes them; undefined when they may have one. */
  private async refusalOf({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InsightRunSkipReason | undefined> {
    const { rollout, users, authz } = this.members;
    if (!(await rollout.isEnabled({ projectId }))) return "flag_off";
    const user = await users.findById({ id: userId });
    if (!user) return "user_missing";
    if (user.deactivatedAt !== null) return "no_access";
    const mayRead = await authz.hasProjectPermission({
      userId,
      projectId,
      permission: BOARD_READ_PERMISSION,
    });
    if (!mayRead) return "no_access";
    const mayAsk = await authz.hasProjectPermission({
      userId,
      projectId,
      permission: LANGY_ASK_PERMISSION,
    });
    if (!mayAsk) return "langy_off";
    return (await this.confirmedOrganization({ projectId })) ? void 0 : "organization_unconfirmed";
  }

  /** Whether the run may spend: the installation sends no email, or a member has confirmed. */
  private async confirmedOrganization({ projectId }: { projectId: string }): Promise<boolean> {
    const { mail, projects, organizations } = this.members;
    if (isEmailUnconfigured({ mail: await mail.getMailDelivery() })) return true;
    const organizationId = await projects.findOrganizationId(projectId);
    return organizationId !== undefined && organizations.holdsConfirmedMember({ organizationId });
  }

  /** Read as a stored board's widgets are: refused alike while widgets are off for the project. */
  private async readTemplateBoard({
    projectId,
    templateId,
  }: {
    projectId: string;
    templateId: string;
  }): Promise<BoardRead> {
    await this.members.dashboards.assertDashboardWidgetsEnabled({ projectId });
    return templateBoardOf({ templateId });
  }

  private async readBoard({
    projectId,
    dashboardId,
    viewer,
  }: {
    projectId: string;
    dashboardId: string;
    viewer: Viewer;
  }): Promise<BoardRead> {
    const { dashboards } = this.members;
    const stored = await dashboards.getBoard({ projectId, dashboardId, viewer });
    // Asked by board: the dashboard module then reads an Organization board's own project.
    const onBoard = await dashboards.listDashboardWidgets({
      projectId,
      dashboardId: stored.id,
      viewer,
    });
    return readBoardWith({
      board: stored,
      onBoard: onBoard.filter((widget) => widget.dashboardId === stored.id),
      readsOwnProjectOnly: boardReadsOnly({ projectId, board: stored }),
    });
  }
}
