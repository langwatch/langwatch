/**
 * The dashboard feature's application: what its doors call. It holds the
 * services, peers and ports the feature reaches, making here the decisions
 * each transport used to make itself: alert redaction, who's asking, dashboard address.
 */
import {
  AnalyticsApi,
  LangWatchQLNotEnabledError,
  type AnalyticsApi as AnalyticsApiContract,
  type DashboardWidget,
  type DashboardWidgetDefinitionInput,
  type LangWatchQLBudgetOverflowMode,
  type LangWatchQLCaller,
  type LangWatchQLKeyReach,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import { assertProjectAcceptsWrites } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  AutomationApi,
  type AutomationApi as AutomationApiContract,
  type Trigger,
} from "@langwatch/automation-contract";
import {
  DashboardApi,
  DashboardsNotEnabledError,
  dashboardConfig,
  type Dashboard,
  type Board,
  type BoardSummary,
  type DashboardDataFrom,
  type DashboardDataFromSources,
  type DashboardHomeProduct,
  type DashboardProject,
  type DashboardScope,
  type DashboardScopeImpact,
  type DashboardScopeProjects,
  type DashboardSidebar,
  type DashboardSidebarArea,
  type DashboardSidebarOrder,
  type DashboardSidebarPlacements,
  type DashboardStar,
  type StarredDashboard,
  type DashboardGraphCountScope,
  type DashboardSourcePresence,
  type DashboardSummary,
  type DashboardViewer,
  type Graph,
  type OrganizationBoard,
  type GraphLayout,
  type SavedView,
  type SavedViewJson,
  type SavedViewPeriod,
  type SavedWorkbenchChart,
  type SavedWorkbenchChartDefinitionUpdate,
  type DashboardUsageCount,
  type DashboardServerConfig,
} from "@langwatch/dashboard-contract";
import type { FeatureSetup } from "@langwatch/process";
import {
  isAggregateProjectKind,
  ProjectApi,
  type ProjectApi as ProjectApiContract,
} from "@langwatch/project-contract";
import { UserApi } from "@langwatch/user-contract";

import type { DashboardRepositories } from "../repositories/dashboard.repositories.ts";
import { answeredBoard } from "../rules/answered-board.rules.ts";
import { dashboardPlatformUrl } from "../rules/dashboard-platform-url.rules.ts";
import { BoardService } from "../services/board.service.ts";
import {
  DashboardAccessService,
  type DashboardsRollout,
} from "../services/dashboard-access.service.ts";
import { DashboardDataFromService } from "../services/dashboard-data-from.service.ts";
import { DashboardScopeService } from "../services/dashboard-scope.service.ts";
import { DashboardSidebarOrderService } from "../services/dashboard-sidebar-order.service.ts";
import { DashboardSidebarPlacementService } from "../services/dashboard-sidebar-placement.service.ts";
import { DashboardStarService } from "../services/dashboard-star.service.ts";
import { DashboardWidgetService } from "../services/dashboard-widget.service.ts";
import { DashboardService, type WorkbenchAccess } from "../services/dashboard.service.ts";
import { OrganizationBoardService } from "../services/organization-board.service.ts";
import { SavedViewService } from "../services/saved-view.service.ts";
import { SavedWorkbenchChartPolicyService } from "../services/saved-workbench-chart-policy.service.ts";
import { SavedWorkbenchChartService } from "../services/saved-workbench-chart.service.ts";
import { SourcePresenceService } from "../services/source-presence.service.ts";

type DashboardDependencies = Readonly<{
  analytics: typeof AnalyticsApi;
  authz: typeof AuthzApi;
  automation: typeof AutomationApi;
  projects: typeof ProjectApi;
  users: typeof UserApi;
}>;

type DashboardSetup = FeatureSetup<
  DashboardDependencies,
  DashboardServerConfig,
  DashboardRepositories
>;

/** The member's own content protections, and the identity a session-authenticated run uses. */
interface WorkbenchCaller {
  resolveProtections(input: {
    actorId: string;
    projectId: string;
  }): Promise<LangWatchQLProtections>;
  resolveRunCaller(input: {
    actorId: string;
    projectId: string;
  }): Promise<Readonly<{ project: LangWatchQLCaller; protections: LangWatchQLProtections }>>;
}

/**
 * Thin adapter to AnalyticsApi: forwards rollout gate and RBAC checks while
 * adapting actorId naming to userId (AnalyticsApi owns protection logic).
 */
class AnalyticsWorkbenchAccess implements WorkbenchAccess {
  constructor(private readonly analytics: AnalyticsApiContract) {}

  isWorkbenchEnabled(input: { projectId: string }): Promise<boolean> {
    return this.analytics.isWorkbenchEnabled(input);
  }
}

class AnalyticsWorkbenchCaller implements WorkbenchCaller {
  constructor(private readonly analytics: AnalyticsApiContract) {}

  resolveProtections(input: { actorId: string; projectId: string }) {
    return this.analytics.resolveProtections({
      userId: input.actorId,
      projectId: input.projectId,
    });
  }

  resolveRunCaller(input: { actorId: string; projectId: string }) {
    return this.analytics.resolveRunCaller({
      userId: input.actorId,
      projectId: input.projectId,
    });
  }
}

/**
 * `release_dashboards`, answered by Analytics, which owns the reporting area's
 * rollout flags — the same peer the Workbench gate is composed from.
 */
class AnalyticsDashboardsRollout implements DashboardsRollout {
  constructor(private readonly analytics: AnalyticsApiContract) {}

  isDashboardsEnabled(input: { projectId: string }): Promise<boolean> {
    return this.analytics.isDashboardsEnabled(input);
  }
}

export class DashboardModule implements DashboardApi {
  static readonly contract = DashboardApi;
  static readonly dependencies = {
    analytics: AnalyticsApi,
    authz: AuthzApi,
    automation: AutomationApi,
    projects: ProjectApi,
    users: UserApi,
  };
  /** The shared deployment origin, absent where the deployment named no `BASE_HOST`. */
  static readonly config = dashboardConfig;

  #dashboards: DashboardService;
  #boards: BoardService;
  #organizationBoards: OrganizationBoardService;
  #stars: DashboardStarService;
  #sidebarOrders: DashboardSidebarOrderService;
  #sidebarPlacements: DashboardSidebarPlacementService;
  #scopes: DashboardScopeService;
  #dataFrom: DashboardDataFromService;
  #charts: SavedWorkbenchChartService;
  #savedViews: SavedViewService;
  #widgets: DashboardWidgetService;
  #sourcePresence: SourcePresenceService;
  #rollout: DashboardsRollout;
  #analytics: AnalyticsApiContract;
  #automation: AutomationApiContract;
  #projects: ProjectApiContract;
  #workbenchAccess: WorkbenchAccess;
  #workbenchCaller: WorkbenchCaller;
  readonly #publicBaseUrl: string | undefined;

  private constructor({
    services,
    peers,
    workbench,
    rollout,
    publicBaseUrl,
  }: Readonly<{
    services: Readonly<{
      dashboards: DashboardService;
      boards: BoardService;
      organizationBoards: OrganizationBoardService;
      stars: DashboardStarService;
      sidebarOrders: DashboardSidebarOrderService;
      sidebarPlacements: DashboardSidebarPlacementService;
      scopes: DashboardScopeService;
      dataFrom: DashboardDataFromService;
      charts: SavedWorkbenchChartService;
      savedViews: SavedViewService;
      widgets: DashboardWidgetService;
      sourcePresence: SourcePresenceService;
    }>;
    peers: Readonly<{
      analytics: AnalyticsApiContract;
      automation: AutomationApiContract;
      projects: ProjectApiContract;
    }>;
    workbench: Readonly<{ access: WorkbenchAccess; caller: WorkbenchCaller }>;
    rollout: DashboardsRollout;
    publicBaseUrl: string | undefined;
  }>) {
    this.#dashboards = services.dashboards;
    this.#boards = services.boards;
    this.#organizationBoards = services.organizationBoards;
    this.#stars = services.stars;
    this.#sidebarOrders = services.sidebarOrders;
    this.#sidebarPlacements = services.sidebarPlacements;
    this.#scopes = services.scopes;
    this.#dataFrom = services.dataFrom;
    this.#charts = services.charts;
    this.#savedViews = services.savedViews;
    this.#widgets = services.widgets;
    this.#sourcePresence = services.sourcePresence;
    this.#rollout = rollout;
    this.#analytics = peers.analytics;
    this.#automation = peers.automation;
    this.#projects = peers.projects;
    this.#workbenchAccess = workbench.access;
    this.#workbenchCaller = workbench.caller;
    this.#publicBaseUrl = publicBaseUrl;
  }

  static create(setup: DashboardSetup): DashboardModule {
    const analytics: AnalyticsApiContract = setup.dependencies.analytics;
    const workbenchAccess = new AnalyticsWorkbenchAccess(analytics);
    const workbenchCaller = new AnalyticsWorkbenchCaller(analytics);
    const repository = setup.repositories.dashboards;
    const boards = setup.repositories.boards;
    const { projects, authz } = setup.dependencies;
    const rollout = new AnalyticsDashboardsRollout(analytics);
    const access = DashboardAccessService.create({ repository: boards, projects, rollout, authz });

    const organizationBoards = OrganizationBoardService.create({
      repository: boards,
      access,
      projects,
      users: setup.dependencies.users,
    });

    return new DashboardModule({
      services: {
        dashboards: DashboardService.create({ repository, workbenchAccess }),
        boards: BoardService.create({ repository: boards, access }),
        organizationBoards,
        stars: DashboardStarService.create({ repository: boards, access }),
        sidebarOrders: DashboardSidebarOrderService.create({ repository: boards }),
        sidebarPlacements: DashboardSidebarPlacementService.create({
          repository: boards,
          library: organizationBoards,
        }),
        scopes: DashboardScopeService.create({ repository: boards, access, projects, authz }),
        dataFrom: DashboardDataFromService.create({ repository: boards, access, projects, authz }),
        charts: SavedWorkbenchChartService.create({
          repository: setup.repositories.dashboards,
          policy: SavedWorkbenchChartPolicyService.create({ analytics }),
          analytics,
        }),
        savedViews: SavedViewService.create({ repository: setup.repositories.savedViews }),
        widgets: DashboardWidgetService.create({
          repository: setup.repositories.dashboardWidgets,
          analytics,
          boards: access,
        }),
        sourcePresence: SourcePresenceService.create({ analytics }),
      },
      peers: {
        analytics,
        automation: setup.dependencies.automation,
        projects: setup.dependencies.projects,
      },
      workbench: { access: workbenchAccess, caller: workbenchCaller },
      rollout,
      publicBaseUrl: setup.config.publicBaseUrl,
    });
  }

  // -- the Analytics Reports boards ------------------------------------------

  /** The project's dashboards, each with the number of cards its grid renders. */
  countUsage(input: { projectIds: readonly string[] }): Promise<DashboardUsageCount> {
    return this.#dashboards.countUsage(input);
  }

  /** The Reports boards, each with the number of cards its grid renders. */
  getAll(input: {
    projectId: string;
    graphCountScope: DashboardGraphCountScope;
    viewer?: DashboardViewer;
  }): Promise<DashboardSummary[]> {
    return this.#dashboards.getAll(input);
  }

  /** One dashboard with its graphs, in grid order. */
  getById(input: {
    projectId: string;
    dashboardId: string;
    viewer?: DashboardViewer;
  }): Promise<Dashboard & { graphs: Graph[] }> {
    return this.#dashboards.getById(input);
  }

  /** A new dashboard, appended after the current last. */
  create(input: { projectId: string; name: string }): Promise<Dashboard> {
    return this.#dashboards.create(input);
  }

  /** A dashboard's name. */
  rename(input: {
    projectId: string;
    dashboardId: string;
    name: string;
    viewer?: DashboardViewer;
  }): Promise<Dashboard> {
    return this.#dashboards.rename(input);
  }

  /** Removes a dashboard, cascading to its graphs. */
  delete(input: {
    projectId: string;
    dashboardId: string;
    viewer?: DashboardViewer;
  }): Promise<Dashboard> {
    return this.#dashboards.delete(input);
  }

  /** The legacy board `order`; written only by the REST reorder endpoint. */
  reorder(input: {
    projectId: string;
    dashboardIds: string[];
    viewer?: DashboardViewer;
  }): Promise<{ success: true }> {
    return this.#dashboards.reorder(input);
  }

  /** The project's first dashboard, created on demand; none is created under an aggregate. */
  async getOrCreateFirst(input: {
    projectId: string;
    viewer?: DashboardViewer;
  }): Promise<Dashboard[]> {
    return this.#dashboards.getOrCreateFirst({
      ...input,
      acceptsWrites: await this.#acceptsWrites(input.projectId),
    });
  }

  /** ADR-177 decision 8: nothing is written under an aggregate's tenant. */
  async #acceptsWrites(projectId: string): Promise<boolean> {
    const project = await this.#projects.findById(projectId);

    return !isAggregateProjectKind(project?.kind);
  }

  /** Saved-view writes sit under `traces:view`, which the door reads as a read, so ask here. */
  async #refuseOnAggregate(projectId: string): Promise<void> {
    const project = await this.#projects.findById(projectId);

    assertProjectAcceptsWrites({ kind: project?.kind });
  }

  /** The member's stars (boards and templates) for this project, in their own order. */
  listStarred(input: { projectId: string; userId: string }): Promise<StarredDashboard[]> {
    return this.#stars.listStarred(input);
  }

  /**
   * Stars a board or template for the member; appends at the end and is idempotent.
   * Star writes sit under `analytics:view`, so they ask the aggregate guard here too.
   */
  async star(input: {
    projectId: string;
    userId: string;
    star: DashboardStar;
  }): Promise<{ success: true }> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#stars.star(input);
  }

  async unstar(input: {
    projectId: string;
    userId: string;
    star: DashboardStar;
  }): Promise<{ success: true }> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#stars.unstar(input);
  }

  /** Rewrites the member's star order from the stars given, in the order given. */
  async reorderStars(input: {
    projectId: string;
    userId: string;
    stars: DashboardStar[];
  }): Promise<{ success: true }> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#stars.reorderStars(input);
  }

  /** The member's own order of a product sidebar's Dashboards section in the organization. */
  getSidebarOrder(input: {
    organizationId: string;
    userId: string;
    homeProduct: DashboardSidebarArea;
  }): Promise<DashboardSidebarOrder> {
    return this.#sidebarOrders.getSidebarOrder(input);
  }

  /** Replaces the member's own order of a product sidebar's Dashboards section. */
  setSidebarOrder(input: {
    organizationId: string;
    userId: string;
    homeProduct: DashboardSidebarArea;
    dashboardIds: readonly string[];
  }): Promise<{ success: true }> {
    return this.#sidebarOrders.setSidebarOrder(input);
  }

  /** The member's placements on every sidebar here, their Dashboards stars included. */
  getSidebarPlacements(input: {
    organizationId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardSidebarPlacements> {
    return this.#sidebarPlacements.getPlacements(input);
  }

  /** Add existing, or a tick in Star on: stars boards the member may see on one sidebar. */
  addToSidebar(input: {
    organizationId: string;
    viewer: DashboardViewer;
    sidebar: DashboardSidebar;
    dashboardIds: readonly string[];
  }): Promise<{ success: true }> {
    return this.#sidebarPlacements.add(input);
  }

  /** Remove from <area>, or an untick in Star on: the member's own sidebar only. */
  removeFromSidebar(input: {
    organizationId: string;
    viewer: DashboardViewer;
    sidebar: DashboardSidebar;
    dashboardId: string;
  }): Promise<{ success: true }> {
    return this.#sidebarPlacements.remove(input);
  }

  /** Where a reader opens each of these Reports boards. */
  getDashboardLinks(input: {
    projectId: string;
    dashboardIds: string[];
  }): Promise<Record<string, string>> {
    return this.#links({ ...input, pathOf: (id) => `/analytics/reports?dashboard=${id}` });
  }

  /** Where a reader opens each of these Dashboards boards. */
  getBoardLinks(input: {
    projectId: string;
    dashboardIds: string[];
  }): Promise<Record<string, string>> {
    return this.#links({ ...input, pathOf: (id) => `/dashboards/${id}` });
  }

  async #links(input: {
    projectId: string;
    dashboardIds: string[];
    pathOf: (dashboardId: string) => string;
  }): Promise<Record<string, string>> {
    const project = await this.#projects.findSummaryById(input.projectId);
    if (!project) throw new Error(`Project ${input.projectId} has no summary to link against`);

    return Object.fromEntries(
      input.dashboardIds.map((dashboardId) => [
        dashboardId,
        dashboardPlatformUrl({
          publicBaseUrl: this.#publicBaseUrl,
          projectSlug: project.slug,
          path: input.pathOf(dashboardId),
        }),
      ]),
    );
  }

  // -- the Dashboards area (`release_dashboards`) -----------------------------

  /** The boards the viewer may see here, each with its widget count and their star. */
  async findBoards(input: {
    projectId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
    includeOrganization?: boolean;
  }): Promise<BoardSummary[]> {
    return (await this.#boards.findBoards(input)).map((board) => answeredBoard(board));
  }

  /** Every board the member may see across the organization: the `/dashboards` library. */
  findBoardsInOrganization(input: {
    organizationId: string;
    viewer: DashboardViewer;
  }): Promise<OrganizationBoard[]> {
    return this.#organizationBoards.findBoards(input);
  }

  /** One board of the organization by id, as the library would list it. */
  getBoardInOrganization(input: {
    organizationId: string;
    viewer: DashboardViewer;
    dashboardId: string;
  }): Promise<OrganizationBoard> {
    return this.#organizationBoards.getBoard(input);
  }

  /** Where the member may store a board made outside a project view, by name. */
  findStoreProjects(input: {
    organizationId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardProject[]> {
    return this.#organizationBoards.findStoreProjects(input);
  }

  /** One board the viewer may open here. */
  async getBoard(input: {
    projectId: string;
    dashboardId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<Board> {
    return answeredBoard(await this.#boards.getBoard(input));
  }

  /** A new board; a member's own My dashboard starts starred for them, at Only me. */
  async createBoard(input: {
    projectId: string;
    name: string;
    createdById?: string;
    createdByApiKeyId?: string;
    /** Made at this scope in the same write; the door asked what setting it later would. */
    scope?: DashboardScope;
    homeProduct?: DashboardHomeProduct;
    starred?: boolean;
  }): Promise<Board> {
    await this.#requireDashboardsEnabled(input.projectId);
    return answeredBoard(await this.#boards.createBoard(input));
  }

  /** A board's inline name and description. */
  async updateBoard(input: {
    projectId: string;
    dashboardId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
    name?: string;
    description?: string | null;
  }): Promise<Board> {
    await this.#requireDashboardsEnabled(input.projectId);
    return answeredBoard(await this.#boards.updateBoard(input));
  }

  /** Removes a board with its widgets and every member's star of it. */
  async deleteBoard(input: {
    projectId: string;
    dashboardId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<Board> {
    await this.#requireDashboardsEnabled(input.projectId);
    return answeredBoard(await this.#boards.deleteBoard(input));
  }

  /** Rehomes a board in the project that owns it; answers it as the library now lists it. */
  async moveBoard(input: {
    projectId: string;
    dashboardId: string;
    homeProduct: DashboardHomeProduct;
    viewer: DashboardViewer;
  }): Promise<OrganizationBoard> {
    await this.#requireDashboardsEnabled(input.projectId);
    const moved = await this.#scopes.move(input);
    const organizationId = await this.#projects.getOrganizationId(moved.projectId);
    return this.#organizationBoards.getBoard({
      organizationId,
      viewer: input.viewer,
      dashboardId: moved.id,
    });
  }

  /** Who sees a board: the author's call alone, made in the project that owns it. */
  async setDashboardScope(input: {
    projectId: string;
    dashboardId: string;
    scope: DashboardScope;
    viewer: DashboardViewer;
  }): Promise<Board> {
    await this.#requireDashboardsEnabled(input.projectId);
    return answeredBoard(await this.#scopes.setScope(input));
  }

  /** What the member may pick in a board's Data from, in this organization. */
  findDataFromSources(input: {
    organizationId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardDataFromSources> {
    return this.#dataFrom.findSources(input);
  }

  /** Where a board's widgets read, for every reader, set in the project that owns it. */
  async setBoardDataFrom(input: {
    projectId: string;
    dashboardId: string;
    dataFrom: DashboardDataFrom;
    viewer: DashboardViewer;
  }): Promise<Board> {
    await this.#requireDashboardsEnabled(input.projectId);
    return answeredBoard(await this.#dataFrom.setDataFrom(input));
  }

  /** How many other members starred the author's board, for the confirmation that asks first. */
  async getDashboardScopeImpact(input: {
    projectId: string;
    dashboardId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardScopeImpact> {
    await this.#requireDashboardsEnabled(input.projectId);
    return this.#scopes.getImpact(input);
  }

  /** The projects an Organization board opens under for this member. */
  async listDashboardScopeProjects(input: {
    projectId: string;
    dashboardId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardScopeProjects> {
    await this.#requireDashboardsEnabled(input.projectId);
    return this.#scopes.listProjects(input);
  }

  /** Whether each Flight Deck source ever recorded a row, as this member reads the project. */
  async getSourcePresence(input: {
    projectId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardSourcePresence> {
    await this.#requireDashboardsEnabled(input.projectId);
    return this.#sourcePresence.getPresence({
      projectId: input.projectId,
      userId: input.viewer.userId,
    });
  }

  async #requireDashboardsEnabled(projectId: string): Promise<void> {
    if (!(await this.#rollout.isDashboardsEnabled({ projectId }))) {
      throw new DashboardsNotEnabledError();
    }
  }

  // -- graphs ----------------------------------------------------------------

  /** The project's chart-builder graphs the viewer may see, optionally on one dashboard. */
  listGraphs(input: {
    projectId: string;
    dashboardId?: string;
    viewer?: DashboardViewer;
  }): Promise<Graph[]> {
    return this.#dashboards.listGraphs(input);
  }

  /** One graph. */
  getGraph(input: {
    projectId: string;
    graphId: string;
    viewer?: DashboardViewer;
  }): Promise<Graph> {
    return this.#dashboards.getGraph(input);
  }

  /** A new chart on a dashboard, at a grid position. */
  createGraph(input: {
    projectId: string;
    name: string;
    graph: Record<string, unknown>;
    filters?: Record<string, unknown>;
    dashboardId?: string;
    layout?: Partial<GraphLayout>;
    viewer?: DashboardViewer;
  }): Promise<Graph> {
    return this.#dashboards.createGraph(input);
  }

  /** A chart's name, payload, or filters. */
  updateGraph(input: {
    projectId: string;
    graphId: string;
    name?: string;
    graph?: Record<string, unknown>;
    filters?: Record<string, unknown>;
    viewer?: DashboardViewer;
  }): Promise<Graph> {
    return this.#dashboards.updateGraph(input);
  }

  /** Removes one chart. */
  deleteGraph(input: {
    projectId: string;
    graphId: string;
    viewer?: DashboardViewer;
  }): Promise<Graph> {
    return this.#dashboards.deleteGraph(input);
  }

  /** One chart's grid position. */
  updateGraphLayout(input: {
    projectId: string;
    graphId: string;
    layout: GraphLayout;
    viewer?: DashboardViewer;
  }): Promise<Graph> {
    return this.#dashboards.updateGraphLayout(input);
  }

  /** The whole grid after a drag. */
  batchUpdateGraphLayouts(input: {
    projectId: string;
    layouts: { graphId: string; layout: GraphLayout }[];
    viewer?: DashboardViewer;
  }): Promise<{ success: true }> {
    return this.#dashboards.batchUpdateGraphLayouts(input);
  }

  // -- custom chart widgets --------------------------------------------------

  /**
   * The rollout gate over the widget surface. Analytics owns what a widget
   * means, so it owns whether the project may author one at all.
   */
  assertDashboardWidgetsEnabled(input: { projectId: string }): Promise<void> {
    return this.#analytics.assertDashboardWidgetsEnabled(input);
  }

  /** The project's custom chart widgets, or one board's, the organization's boards included. */
  listDashboardWidgets(input: {
    projectId: string;
    dashboardId?: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<DashboardWidget[]> {
    return this.#widgets.getAll(input);
  }

  /** One custom chart widget; with `onDashboardId`, only if it is on that board. */
  getDashboardWidget(input: {
    projectId: string;
    id: string;
    onDashboardId?: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<DashboardWidget> {
    return this.#widgets.getById(input);
  }

  /** The widget a delete may name; a From LangWatch widget can never be deleted: not found. */
  getDeletableDashboardWidget(input: {
    projectId: string;
    id: string;
    onDashboardId?: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<DashboardWidget> {
    return this.#widgets.getDeletable(input);
  }

  /** A new widget, on the dashboard named or on the unplaced authoring grid. */
  async createDashboardWidget(
    input: {
      projectId: string;
      dashboardId?: string;
      name: string;
      viewer?: DashboardViewer;
      apiKeyId?: string;
      keyReach?: LangWatchQLKeyReach;
    } & DashboardWidgetDefinitionInput,
  ): Promise<DashboardWidget> {
    return this.#widgets.createWidget({
      projectId: input.projectId,
      ...(input.dashboardId === undefined ? {} : { dashboardId: input.dashboardId }),
      input: {
        name: input.name,
        code: input.code,
        queries: input.queries,
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.source === undefined ? {} : { source: input.source }),
      },
      viewer: input.viewer,
      apiKeyId: input.apiKeyId,
      keyReach: input.keyReach,
    });
  }

  /** A widget's name, code, queries, description, prompt or source; the rest is kept. */
  updateDashboardWidget(
    input: {
      projectId: string;
      id: string;
      onDashboardId?: string;
      name?: string;
      viewer?: DashboardViewer;
      apiKeyId?: string;
      keyReach?: LangWatchQLKeyReach;
    } & Partial<DashboardWidgetDefinitionInput>,
  ): Promise<DashboardWidget> {
    return this.#widgets.updateWidget({
      projectId: input.projectId,
      id: input.id,
      viewer: input.viewer,
      apiKeyId: input.apiKeyId,
      keyReach: input.keyReach,
      ...(input.onDashboardId === undefined ? {} : { onDashboardId: input.onDashboardId }),
      input: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.queries === undefined ? {} : { queries: input.queries }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.source === undefined ? {} : { source: input.source }),
      },
    });
  }

  /** Puts one widget on a dashboard, below whatever it would collide with. */
  async assignDashboardWidgetToDashboard(input: {
    projectId: string;
    id: string;
    dashboardId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<DashboardWidget> {
    return this.#widgets.assignToDashboard(input);
  }

  /** Removes one widget; with `onDashboardId`, only if it is on that board. */
  deleteDashboardWidget(input: {
    projectId: string;
    id: string;
    onDashboardId?: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
  }): Promise<void> {
    return this.#widgets.deleteWidget(input);
  }

  /** Moves or resizes one widget; an id naming no widget here changes nothing. */
  async updateDashboardWidgetLayout(input: {
    projectId: string;
    graphId: string;
    layout: GraphLayout;
    viewer?: DashboardViewer;
  }): Promise<{ success: true }> {
    await this.#widgets.updateLayouts({
      projectId: input.projectId,
      layouts: [{ graphId: input.graphId, layout: input.layout }],
      viewer: input.viewer,
    });
    return { success: true };
  }

  /** Moves or resizes several widgets together; ids naming no widget here change nothing. */
  async batchUpdateDashboardWidgetLayouts(input: {
    projectId: string;
    layouts: { graphId: string; layout: GraphLayout }[];
    viewer?: DashboardViewer;
  }): Promise<{ success: true }> {
    await this.#widgets.updateLayouts(input);
    return { success: true };
  }

  /** Where a reader opens the Dashboards list; a placed widget links to its board beneath it. */
  dashboardWidgetPlatformUrl(input: { projectSlug: string }): string {
    return dashboardPlatformUrl({
      publicBaseUrl: this.#publicBaseUrl,
      projectSlug: input.projectSlug,
      path: "/dashboards",
    });
  }

  // -- the alert watching a graph -------------------------------------------

  /** The alerts watching a set of charts, with their provider secrets stripped. */
  async getAlertsForGraphs(input: {
    projectId: string;
    customGraphIds: string[];
  }): Promise<Trigger[]> {
    const triggers = await this.#automation.getByCustomGraphIds(input);

    return triggers.map((trigger) => this.#redacted(trigger));
  }

  /**
   * The alert watching one chart, when a live one does; secrets stripped. An
   * alert switched off or deleted is not one, so a card reads nothing there.
   */
  async findAlertForGraph(input: {
    projectId: string;
    customGraphId: string;
  }): Promise<Trigger | undefined> {
    const trigger = await this.#automation.findByCustomGraphId(input);
    if (trigger === null || !trigger.active || trigger.deleted) return undefined;

    return this.#redacted(trigger);
  }

  // -- saved LangWatchQL workbench charts ------------------------------------

  /** The experimental gate over the whole workbench surface, asked per request. */
  isWorkbenchEnabled(input: { projectId: string }): Promise<boolean> {
    return this.#workbenchAccess.isWorkbenchEnabled(input);
  }

  /** The project's saved charts. */
  async listSavedWorkbenchCharts(input: {
    projectId: string;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart[]> {
    await this.#requireWorkbench(input.projectId);

    return this.#charts.getAll(input);
  }

  /** One saved chart, with its query, parameters and specification. */
  async getSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart> {
    await this.#requireWorkbench(input.projectId);

    return this.#charts.getById(input);
  }

  /** A new saved chart, for a credential that resolved its own protections. */
  createSavedWorkbenchChart(input: {
    projectId: string;
    protections: LangWatchQLProtections;
    name: string;
    definition: unknown;
    id?: string;
  }): Promise<SavedWorkbenchChart> {
    return this.#charts.create(input);
  }

  /** A saved chart's name, its definition, or both. */
  async updateSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    name?: string;
    definitionUpdate?: SavedWorkbenchChartDefinitionUpdate;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart> {
    return this.#charts.update(input);
  }

  /**
   * A new saved chart for a signed-in member. Their own protections are
   * resolved for THIS request and decide what the statement may name: a member
   * who cannot read costs must not save a chart that selects them.
   */
  async createMemberSavedWorkbenchChart(input: {
    projectId: string;
    actorId: string;
    name: string;
    definition: unknown;
  }): Promise<SavedWorkbenchChart> {
    await this.#requireWorkbench(input.projectId);

    const protections = await this.#workbenchCaller.resolveProtections({
      actorId: input.actorId,
      projectId: input.projectId,
    });

    return this.#charts.create({
      projectId: input.projectId,
      protections,
      name: input.name,
      definition: input.definition,
    });
  }

  /**
   * A member's edit of a saved chart. Protections are resolved for this
   * request rather than remembered from the save, so a member whose
   * permissions narrowed cannot name a column they may no longer read.
   */
  async updateMemberSavedWorkbenchChart(input: {
    projectId: string;
    actorId: string;
    chartId: string;
    name?: string;
    definition?: unknown;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart> {
    await this.#requireWorkbench(input.projectId);
    await this.#charts.getById(input);

    const definitionUpdate =
      input.definition === undefined
        ? undefined
        : {
            definition: input.definition,
            protections: await this.#workbenchCaller.resolveProtections({
              actorId: input.actorId,
              projectId: input.projectId,
            }),
          };

    return this.#charts.update({
      projectId: input.projectId,
      chartId: input.chartId,
      viewer: input.viewer,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(definitionUpdate === undefined ? {} : { definitionUpdate }),
    });
  }

  /** Removes one saved chart. */
  async deleteSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    viewer?: DashboardViewer;
  }): Promise<void> {
    await this.#charts.getById(input);
    return this.#charts.delete({ projectId: input.projectId, chartId: input.chartId });
  }

  /**
   * Puts one saved chart on a dashboard, at a grid position when the caller
   * names one. Placement is a property of the chart rather than of the
   * dashboard's own card list.
   */
  async placeSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    dashboardId: string;
    gridColumn?: number;
    gridRow?: number;
    colSpan?: number;
    rowSpan?: number;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart> {
    // The chart service refuses a board the viewer's Reports does not hold.
    await this.#charts.getById(input);
    return this.#charts.place(input);
  }

  /**
   * Takes one saved chart off whatever dashboard it is on, clearing its grid
   * box with it. The chart itself is untouched.
   */
  async unplaceSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    viewer?: DashboardViewer;
  }): Promise<SavedWorkbenchChart> {
    await this.#charts.getById(input);
    return this.#charts.unplace({ projectId: input.projectId, chartId: input.chartId });
  }

  /** Runs one saved chart for a member, over the period the surface asks for. */
  async runSavedWorkbenchChart(input: {
    projectId: string;
    chartId: string;
    actorId: string;
    timeWindow?: LangWatchQLTimeWindow;
    granularitySeconds?: number;
    onBudgetOverflow?: LangWatchQLBudgetOverflowMode;
    viewer?: DashboardViewer;
  }): Promise<LangWatchQLQueryResult> {
    await this.#requireWorkbench(input.projectId);
    await this.#charts.getById(input);

    const { project, protections } = await this.#workbenchCaller.resolveRunCaller({
      actorId: input.actorId,
      projectId: input.projectId,
    });

    return this.#charts.run({
      projectId: input.projectId,
      chartId: input.chartId,
      viewer: input.viewer,
      execution: {
        project,
        protections,
        ...(input.timeWindow === undefined ? {} : { timeWindow: input.timeWindow }),
        ...(input.granularitySeconds === undefined
          ? {}
          : { granularitySeconds: input.granularitySeconds }),
        ...(input.onBudgetOverflow === undefined
          ? {}
          : { onBudgetOverflow: input.onBudgetOverflow }),
      },
    });
  }

  // -- saved views -----------------------------------------------------------

  /** The project's shared views plus the caller's own personal ones. */
  async listSavedViews(input: {
    projectId: string;
    actorId: string;
    kind?: string;
  }): Promise<SavedView[]> {
    return this.#savedViews.getAll({
      projectId: input.projectId,
      userId: input.actorId,
      acceptsWrites: await this.#acceptsWrites(input.projectId),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
    });
  }

  /** A new view, shared with the project or personal to the caller. */
  async createSavedView(input: {
    projectId: string;
    actorId: string;
    id?: string;
    name: string;
    filters: Record<string, unknown>;
    query?: string;
    period?: SavedViewPeriod;
    personal: boolean;
    kind?: string;
  }): Promise<SavedView> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#savedViews.createView({
      projectId: input.projectId,
      input: {
        ...(input.id === undefined ? {} : { id: input.id }),
        name: input.name,
        filters: input.filters as SavedViewJson,
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.period === undefined ? {} : { period: input.period as SavedViewJson }),
        ...(input.personal ? { userId: input.actorId } : {}),
        ...(input.kind === undefined ? {} : { kind: input.kind }),
      },
    });
  }

  /** Removes one view; a personal view only for the member who owns it. */
  async deleteSavedView(input: {
    projectId: string;
    actorId: string;
    viewId: string;
  }): Promise<SavedView> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#savedViews.delete({
      projectId: input.projectId,
      viewId: input.viewId,
      userId: input.actorId,
    });
  }

  /** Renames one view, under the same ownership rule. */
  async renameSavedView(input: {
    projectId: string;
    actorId: string;
    viewId: string;
    name: string;
  }): Promise<SavedView> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#savedViews.rename({
      projectId: input.projectId,
      viewId: input.viewId,
      name: input.name,
      userId: input.actorId,
    });
  }

  /** The order the tab strip lists them in, under the same ownership rule. */
  async reorderSavedViews(input: {
    projectId: string;
    actorId: string;
    viewIds: string[];
  }): Promise<{ success: true }> {
    await this.#refuseOnAggregate(input.projectId);

    return this.#savedViews.reorder({
      projectId: input.projectId,
      viewIds: input.viewIds,
      userId: input.actorId,
    });
  }

  /**
   * The workbench's rollout gate, asked after the door has placed the caller
   * by permission. Reads refuse too, and deliberately: a surface that listed
   * charts while the feature was off would announce what nobody can use.
   */
  async #requireWorkbench(projectId: string): Promise<void> {
    const enabled = await this.#workbenchAccess.isWorkbenchEnabled({ projectId });
    if (!enabled) throw new LangWatchQLNotEnabledError();
  }

  /**
   * One trigger with its action parameters stripped, always empty since the
   * per-provider redaction composition was deleted — this process composes
   * none, so no provider's stored secret ever leaves the server.
   */
  #redacted(trigger: Trigger): Trigger {
    return {
      ...trigger,
      actionParams: {},
    };
  }
}
