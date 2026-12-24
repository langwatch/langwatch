/**
 * The insight module installed over memory with the peers a daily run asks, each scripted by
 * the test: who exists, who may read, which boards hold which widgets, and what Langy answers.
 * Who may open a board is not scripted: the dashboard module's own scope rules answer it.
 */

import {
  type AnalyticsApi,
  CustomChartPlaygroundNotEnabledError,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type Board,
  type DashboardApi,
  type DashboardDataFrom,
  type DashboardHomeProduct,
  DashboardNotFoundError,
  type DashboardScope,
  dashboardStanding,
  type DashboardViewer,
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  DEFAULT_DASHBOARD_SCOPE,
} from "@langwatch/dashboard-contract";
import {
  buildProcessDefinition,
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  type IntentContext,
  ProcessManagerService,
} from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_PIPELINE_NAME,
  INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
  INSIGHT_RUN_FINDINGS_FENCE_TAG,
  type InsightRunBoard,
  insightRunSettledEventDataSchema,
} from "@langwatch/insight-contract";
import {
  extractLangyTextFromParts,
  LANGY_CARD_FAILED_PART_TYPE,
  LANGY_CARD_FENCE_TAG,
  LANGY_CARD_PART_TYPE,
  LangyIdempotencyMismatchError,
  type LangyApi,
  type LangyMessagePart,
  langyMessagePartSchema,
  type LangyStartUnattendedTurnInput,
  type LangyTurnSettlementWait,
  type LangyTurnSettlementWaitInput,
  LangyTurnsRateLimitedError,
  salvageLangyDerivedCard,
  splitLangyCardFences,
} from "@langwatch/langy-contract";
import {
  ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  ORGANIZATION_MEMBER_REMOVED_EVENT_VERSION,
  type OrganizationMemberRemovedEventData,
  organizationMemberRemovedEventDataSchema,
} from "@langwatch/organization-contract";
import {
  PROJECT_ARCHIVED_EVENT_TYPE,
  PROJECT_ARCHIVED_EVENT_VERSION,
  type ProjectArchivedEventData,
  projectArchivedEventDataSchema,
  type ProjectApi,
} from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { z } from "zod";

import { INSIGHT_DAILY_RUN_INTENT } from "../../eventing/insight-daily-run.intent.ts";
import {
  INSIGHT_DAILY_RUN_PROCESS_NAME,
  type InsightDailyRunState,
} from "../../eventing/insight-daily-run.process.ts";
import { INSIGHT_SCHEDULE_RECONCILE_INTENT } from "../../eventing/insight-daily-schedule-reconcile.intent.ts";
import { INSIGHT_SCHEDULE_RECONCILE_PROCESS_NAME } from "../../eventing/insight-daily-schedule-reconcile.process.ts";
import { dailyScheduleId } from "../../rules/insight-daily-run.rules.ts";
import { installInsight, type InsightRunPeers, PROJECT } from "./insight.fixture.ts";

export const MEMBER = "user-member";
export const OTHER_MEMBER = "user-other";
export const BOARD: InsightRunBoard = { kind: "dashboard", id: "dashboard-1", name: "Costs" };
export const ORGANIZATION = "organization-1";

/** What the analytics module answers the run's person may see; a query is validated with it. */
export const PROTECTIONS: LangWatchQLProtections = {
  canSeeCosts: true,
  catalogue: { permissions: ["analytics:view", "traces:view"] },
};

/** What a widget's query answers the board check unless a test says otherwise: no rows. */
const NO_ROWS: LangWatchQLQueryResult = {
  columns: [],
  rows: [],
  statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: true,
};

type Project = NonNullable<Awaited<ReturnType<ProjectApi["findById"]>>>;
type Widget = Awaited<ReturnType<DashboardApi["listDashboardWidgets"]>>[number];

/** The queries the default board's two widgets store; a finding keeps no other. */
export const COST_QUERY = "from traces | sum(cost)";
export const ERRORS_QUERY = "from traces | count(errors)";

type ScriptedWidget = {
  id: string;
  name: string;
  queries?: string[];
  gridRow?: number;
  gridColumn?: number;
};

/**
 * A stored board. Left out, it is the run's own project's, at the scope Project, with no
 * author: what every board was before scope existed. It is homed in LLM Ops with no Data from.
 */
type ScriptedBoard = {
  name: string;
  widgets: ScriptedWidget[];
  scope?: DashboardScope;
  createdById?: string;
  projectId?: string;
  organizationId?: string;
  homeProduct?: DashboardHomeProduct;
  dataFrom?: DashboardDataFrom;
};

/** One finding as Langy writes it; a test adds or removes fields to make it good or bad. */
export function finding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "Checkout cost doubled",
    body: "Cost on checkout rose from 41 to 96 dollars against the day before.",
    tone: "bad",
    ...overrides,
  };
}

const FENCE = "```";

/** An answer as the daily-insights skill ends it: prose, then the one card of findings. */
export function answerWith(
  findings: readonly Record<string, unknown>[],
  card: Record<string, unknown> = {},
): string {
  return [
    "I read each widget over the window.",
    "",
    `${FENCE}${LANGY_CARD_FENCE_TAG}`,
    JSON.stringify({ kind: "insights", blockId: "daily-insights", ...card, findings }),
    FENCE,
  ].join("\n");
}

/** An answer as a run that started before the card ends it: prose, then the fenced block. */
export function blockAnswerWith(findings: readonly Record<string, unknown>[]): string {
  return [
    "I read each widget over the window.",
    "",
    `${FENCE}${INSIGHT_RUN_FINDINGS_FENCE_TAG}`,
    JSON.stringify({ findings }),
    FENCE,
  ].join("\n");
}

/**
 * The parts of a settled answer as Langy's relay stamps them, by the contract's own scanner
 * and salvage: each card fence is a typed part, or a failed one, and the rest is prose.
 */
export function stampedParts(answer: string): LangyMessagePart[] {
  return splitLangyCardFences(answer).map((segment, at): LangyMessagePart => {
    if (segment.type === "text") return { type: "text", text: segment.text, role: "assistant" };
    const parsed = salvageLangyDerivedCard(segment.raw);
    if (!parsed.ok) {
      return { type: LANGY_CARD_FAILED_PART_TYPE, blockId: `failed-block-${at}`, raw: segment.raw };
    }
    return langyMessagePartSchema.parse({
      type: LANGY_CARD_PART_TYPE,
      blockId: parsed.card.blockId,
      kind: parsed.card.kind,
      provenance: "derived",
      card: parsed.card,
      ...(parsed.repaired ? { repaired: true } : {}),
    });
  });
}

export function project({
  kind,
  archived,
  firstMessage,
}: {
  kind: string;
  archived: boolean;
  firstMessage: boolean;
}): Project {
  return {
    id: PROJECT,
    name: "Shop",
    slug: "shop",
    apiKey: "",
    lwqlKey: "",
    teamId: "team-1",
    language: "en",
    framework: "other",
    kind,
    firstMessage,
    integrated: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: archived ? new Date(0) : null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: {},
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
  };
}

function widget({
  boardId,
  projectId,
  at,
  scripted,
}: {
  boardId: string;
  projectId: string;
  at: number;
  scripted: ScriptedWidget;
}): Widget {
  const instant = Temporal.Instant.fromEpochMilliseconds(0);
  return {
    id: scripted.id,
    projectId,
    name: scripted.name,
    definition: {
      version: 1,
      code: "",
      queries: (scripted.queries ?? []).map((sql, at) => ({ name: `query-${at}`, sql })),
    },
    createdAt: instant,
    updatedAt: instant,
    dashboardId: boardId,
    gridColumn: scripted.gridColumn ?? 0,
    gridRow: scripted.gridRow ?? at,
    colSpan: 1,
    rowSpan: 1,
  };
}

class PeerRefusal extends HandledError {}

/** A refusal as a peer module answers it: a handled error, told apart by its code alone. */
export function refusal(code: string): Error {
  return new PeerRefusal(code, `refused: ${code}`, { httpStatus: 403 });
}

/**
 * What the test controls. Each field is read when the run asks, so a test changes it between
 * two runs: remove a member's access, delete a board, turn the flag off.
 */
export function runWorld() {
  return {
    flagOn: true,
    /** `release_insight_actions`, on top of `flagOn`. */
    actionsOn: true,
    project: { kind: "application", archived: false } as { kind: string; archived: boolean } | null,
    /** Who exists; `true` marks a deactivated account. */
    users: new Map<string, { deactivated: boolean }>([
      [MEMBER, { deactivated: false }],
      [OTHER_MEMBER, { deactivated: false }],
    ]),
    /** Who holds analytics:view in the project. */
    readers: new Set<string>([MEMBER, OTHER_MEMBER]),
    /** Who holds langy:create in the project. */
    askers: new Set<string>([MEMBER, OTHER_MEMBER]),
    boards: new Map<string, ScriptedBoard>([
      [
        BOARD.id,
        {
          name: "Costs",
          widgets: [
            { id: "widget-cost", name: "Cost per day", queries: [COST_QUERY] },
            { id: "widget-errors", name: "Errors per day", queries: [ERRORS_QUERY] },
          ],
        },
      ],
    ]),
    /** Thrown by a stored board's read when set, as the dashboard module refuses it. */
    boardReadError: null as Error | null,
    /** Whether the project's dashboard widgets are open; closed, the widget check refuses. */
    widgetsOpen: true,
    /** The queries the analytics module refuses, and its refusal to say what the person sees. */
    lwql: {
      refused: new Set<string>(),
      protectionsError: null as Error | null,
      /** What the board check's run of a widget's query is refused with, by statement. */
      broken: new Map<string, Error>(),
      /** What a statement answers the board check, by statement; any other answers no rows. */
      answers: new Map<string, Pick<LangWatchQLQueryResult, "columns" | "rows">>(),
      /** The missing attributes that alone empty a statement's result, by statement. */
      unseen: new Map<string, string[]>(),
    },
    /** Whether the project ever took a trace; one that never did is told of no silence. */
    hasReceivedTraces: true,
    /** Whether the project took any trace since a run's window began. */
    hasNewTraces: true,
    /** The origins of those traces; a read that leaves them all out finds none. */
    newTraceOrigins: ["application"] as string[],
    /** The conversation Langy's traces among them belong to. */
    newLangyConversationId: "conversation-of-a-person",
    /** The projects of the member's organisation, as the project module lists them. */
    organizationProjects: [PROJECT],
    langy: {
      /** Thrown by the start when set, as Langy refuses or fails it. */
      startError: null as Error | null,
      /** The conversations Langy says a run started, or its failure to say. */
      runConversations: [] as string[] | Error,
      /** The project's unattended window is full: Langy refuses every turn it counts. */
      isWindowFull: false,
      answer: answerWith([]),
      /** Replaces the settled answer when set: a failed turn, a question, a turn that hangs. */
      settle: null as
        | ((input: LangyTurnSettlementWaitInput) => Promise<LangyTurnSettlementWait>)
        | null,
    },
  };
}

export type RunWorld = ReturnType<typeof runWorld>;

function scriptedLangy(world: RunWorld) {
  const starts: LangyStartUnattendedTurnInput[] = [];
  const waits: LangyTurnSettlementWaitInput[] = [];
  const stops: { conversationId: string; turnId: string; userId: string }[] = [];
  const runConversationAsks: { projectId: string; since: number }[] = [];
  /** Langy's own idempotency: one turn per key, and a key reused for other words is refused. */
  const turns = new Map<string, { text: string; conversationId: string; turnId: string }>();
  const api = createApiFixture<LangyApi>({
    findTurnKeyIds: async () => [],
    findRunConversationIds: async ({ projectId, since }) => {
      runConversationAsks.push({ projectId, since: since.epochMilliseconds });
      const { runConversations } = world.langy;
      if (runConversations instanceof Error) throw runConversations;
      return runConversations;
    },
    startUnattendedTurn: async (input) => {
      starts.push(input);
      if (world.langy.startError) throw world.langy.startError;
      if (world.langy.isWindowFull && input.isExemptFromRateLimit !== true) {
        throw new LangyTurnsRateLimitedError({ retryAfterSeconds: 60 });
      }
      const known = turns.get(input.idempotencyKey);
      if (known && known.text !== input.text) throw new LangyIdempotencyMismatchError();
      const turn = known ?? {
        text: input.text,
        conversationId: `conversation-${turns.size + 1}`,
        turnId: `turn-${turns.size + 1}`,
      };
      turns.set(input.idempotencyKey, turn);
      return { conversationId: turn.conversationId, turnId: turn.turnId };
    },
    awaitTurnSettlement: async (input) => {
      waits.push(input);
      if (world.langy.settle) return world.langy.settle(input);
      const parts = stampedParts(world.langy.answer);
      return {
        kind: "settled",
        settlement: {
          succeeded: true,
          outcome: "completed",
          text: extractLangyTextFromParts(parts),
          messageId: `message-of-${input.turnId}`,
          parts,
          error: null,
        },
      };
    },
    stopTurn: async ({ conversationId, turnId, userId }) => {
      stops.push({ conversationId, turnId, userId });
    },
  });
  return { api, starts, waits, stops, turns, runConversationAsks };
}

function storedBoard({ id, board }: { id: string; board: ScriptedBoard }): Board {
  return {
    id,
    projectId: board.projectId ?? PROJECT,
    name: board.name,
    order: 0,
    description: null,
    createdById: board.createdById ?? null,
    scope: board.scope ?? DEFAULT_DASHBOARD_SCOPE,
    organizationId: board.organizationId ?? null,
    homeProduct: board.homeProduct ?? DEFAULT_DASHBOARD_HOME_PRODUCT,
    dataFrom: board.dataFrom ?? null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

type BoardRead = { projectId: string; viewer?: DashboardViewer };

/**
 * The dashboard module's own answer to who opens a board from where, by its real scope rules.
 * A board the reader may not open is not found, exactly as one that does not exist.
 */
function boardReader(world: RunWorld) {
  const standingOf = ({ board, projectId, viewer }: BoardRead & { board: Board }) =>
    dashboardStanding({ board, viewer, place: { projectId, organizationId: ORGANIZATION } });
  const stored = () =>
    [...world.boards].map(([id, board]) => ({ ...storedBoard({ id, board }), board }));
  return {
    open: ({ dashboardId, ...read }: BoardRead & { dashboardId: string }) => {
      const found = stored().find(({ id }) => id === dashboardId);
      if (!found || standingOf({ ...read, board: found }) === "none") {
        throw new DashboardNotFoundError({ projectId: read.projectId });
      }
      return found;
    },
    /** The project's own boards the reader may see: a list by project reaches no other. */
    atHome: (read: BoardRead) =>
      stored().filter((board) => standingOf({ ...read, board }) === "home"),
  };
}

type BoardReadRecord = { read: "board" | "widgets"; viewer: unknown; dashboardId?: string };

export function scriptedDashboard(world: RunWorld) {
  const boardReads: BoardReadRecord[] = [];
  const boards = boardReader(world);
  const widgetsOf = (found: Board & { board: ScriptedBoard }) =>
    found.board.widgets.map((scripted, at) =>
      widget({ boardId: found.id, projectId: found.projectId, at, scripted }),
    );
  const dashboard = createApiFixture<DashboardApi>({
    // Insight's own double of the widget check: closed, it refuses as analytics' contract says.
    assertDashboardWidgetsEnabled: async () => {
      if (!world.widgetsOpen) throw new CustomChartPlaygroundNotEnabledError();
    },
    getBoard: async ({ projectId, dashboardId, viewer }) => {
      boardReads.push({ read: "board", viewer });
      if (world.boardReadError) throw world.boardReadError;
      const { board: _board, ...found } = boards.open({ projectId, dashboardId, viewer });
      return found;
    },
    listDashboardWidgets: async ({ projectId, dashboardId, viewer }) => {
      boardReads.push({ read: "widgets", viewer, ...(dashboardId ? { dashboardId } : {}) });
      return dashboardId === undefined
        ? boards.atHome({ projectId, viewer }).flatMap(widgetsOf)
        : widgetsOf(boards.open({ projectId, dashboardId, viewer }));
    },
  });
  return { dashboard, boardReads };
}

function scriptedAnalytics(world: RunWorld) {
  const validations: { sql: string; protections: unknown; timeWindow: unknown }[] = [];
  const protectionAsks: { userId: string; projectId: string }[] = [];
  const traceAsks: {
    projectId: string;
    source: string;
    since: number;
    excludeOrigins: readonly string[];
    excludeConversationIds: readonly string[];
  }[] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    countLangyKeyQueries: async () => ({ tried: 0, failed: 0, unconfirmed: 0 }),
    findLastOccurredAt: async ({
      projectId,
      source,
      since,
      excludeOrigins = [],
      excludeConversationIds = [],
    }) => {
      traceAsks.push({
        projectId,
        source,
        since: since.epochMilliseconds,
        excludeOrigins,
        excludeConversationIds,
      });
      const isExcludedConversation = excludeConversationIds.includes(world.newLangyConversationId);
      const counted = world.newTraceOrigins.filter(
        (origin) =>
          !excludeOrigins.includes(origin) && !(origin === "langy" && isExcludedConversation),
      );
      return world.hasNewTraces && counted.length > 0 ? [since.add({ hours: 1 })] : [];
    },
    resolveProtections: async (input) => {
      protectionAsks.push(input);
      if (world.lwql.protectionsError) throw world.lwql.protectionsError;
      return PROTECTIONS;
    },
    resolveRunCaller: async ({ projectId }) => ({
      project: { id: projectId, lwqlKey: "" },
      protections: PROTECTIONS,
    }),
    mightJudgeLangWatchQL: () => false,
    findLangWatchQLUnseenAttributes: async ({ sql }) => world.lwql.unseen.get(sql) ?? [],
    executeLangWatchQL: async ({ sql }) => {
      const broken = world.lwql.broken.get(sql);
      if (broken) throw broken;
      return { ...NO_ROWS, ...world.lwql.answers.get(sql) };
    },
    validateLangWatchQL: ({ sql, protections, timeWindow }) => {
      validations.push({ sql, protections, timeWindow });
      if (world.lwql.refused.has(sql)) throw refusal("lwql_not_permitted");
      return { parameters: [], appFunctions: [] };
    },
  });
  return { analytics, validations, protectionAsks, traceAsks };
}

export function scriptedPeers(world: RunWorld) {
  const user = createApiFixture<UserApi>({
    findById: async ({ id }) => {
      const known = world.users.get(id);
      if (!known) return null;
      return {
        id,
        name: "Riley",
        email: `${id}@example.test`,
        emailVerified: true,
        image: null,
        pendingSsoSetup: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        lastLoginAt: null,
        deactivatedAt: known.deactivated ? new Date(0) : null,
      };
    },
  });
  const authz = createApiFixture<AuthzApi>({
    hasProjectPermission: async ({ userId, permission }) =>
      (permission === "analytics:view" && world.readers.has(userId)) ||
      (permission === "langy:create" && world.askers.has(userId)),
  });
  return { user, authz };
}

const FACTS_AGGREGATE_TYPE = "insight_fact_stand_in";

/** Organization's and project's pipelines as their contracts name the facts a clean-up hears. */
function factsStandIn() {
  return definePipeline({
    name: "insight_facts_stand_in",
    aggregate: defineAggregate({ type: FACTS_AGGREGATE_TYPE }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE),
        data: organizationMemberRemovedEventDataSchema,
      }),
      z.object({
        ...EventSchema.shape,
        type: z.literal(PROJECT_ARCHIVED_EVENT_TYPE),
        data: projectArchivedEventDataSchema,
      }),
    ])
    .build();
}

function intentContext({ attempt }: { attempt: number }): IntentContext {
  return {
    processName: INSIGHT_DAILY_RUN_PROCESS_NAME,
    projectId: PROJECT,
    processKey: "schedule",
    tenantId: PROJECT,
    messageKey: "run",
    attempt,
  };
}

/** Who in the organisation confirmed, and how mail is sent; left out, no mail is sent. */
type ConfirmationPeers = Pick<InsightRunPeers, "organization" | "notification">;

export async function installDailyRuns(
  world: RunWorld = runWorld(),
  confirmation: ConfirmationPeers = {},
) {
  const langy = scriptedLangy(world);
  const { dashboard, boardReads } = scriptedDashboard(world);
  const { analytics, ...lwql } = scriptedAnalytics(world);
  /** The organisations whose projects a clean-up asked for, one entry per fact it heard. */
  const listedOrganizations: string[] = [];
  const installed = await installInsight({
    isEnabled: () => world.flagOn,
    isActionsEnabled: () => world.actionsOn,
    peers: {
      ...scriptedPeers(world),
      dashboard,
      analytics,
      langy: langy.api,
      ...confirmation,
      project: {
        findById: async () =>
          world.project
            ? project({ ...world.project, firstMessage: world.hasReceivedTraces })
            : null,
        findOrganizationId: async (projectId) => (projectId === PROJECT ? ORGANIZATION : void 0),
        listIdsByOrganization: async ({ organizationId }) => {
          listedOrganizations.push(organizationId);
          return world.organizationProjects;
        },
      },
    },
  });
  const { eventing, eventStore, processStore } = installed;
  const facts = eventing.register(factsStandIn());

  /** Stores a peer's fact the way its own pipeline would, for the clean-up to hear. */
  const storeFact = ({
    id,
    tenantId,
    occurredAt,
    ...fact
  }: { id: string; tenantId: string; occurredAt: number } & (
    | {
        type: typeof ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE;
        version: string;
        data: OrganizationMemberRemovedEventData;
      }
    | { type: typeof PROJECT_ARCHIVED_EVENT_TYPE; version: string; data: ProjectArchivedEventData }
  )) =>
    facts.service.storeEvents(
      [
        {
          id,
          aggregateId: tenantId,
          aggregateType: FACTS_AGGREGATE_TYPE,
          tenantId: createTenantId(tenantId),
          createdAt: occurredAt,
          occurredAt,
          ...fact,
        },
      ],
      { tenantId: createTenantId(tenantId) },
    );

  const scheduleIdOf = ({ userId = MEMBER, board = BOARD } = {}) =>
    dailyScheduleId({ projectId: PROJECT, userId, board });

  /** A process of the daily run pipeline as it was registered, to drive by hand. */
  const processOf = (processName: string) => {
    const definition = eventing.definitions
      .find(({ metadata }) => metadata.name === INSIGHT_DAILY_RUN_PIPELINE_NAME)
      ?.processManagers.get(processName);
    if (!definition) throw new Error(`The daily run pipeline registered no ${processName}`);
    return definition;
  };

  /** An intent as the pipeline registered it, to carry out by hand. */
  const intentOf = ({ processName, intent }: { processName: string; intent: string }) => {
    const spec = processOf(processName).config.intents?.[intent];
    if (!spec) throw new Error(`${processName} registered no ${intent} intent`);
    return spec;
  };
  const runIntent = () =>
    intentOf({ processName: INSIGHT_DAILY_RUN_PROCESS_NAME, intent: INSIGHT_DAILY_RUN_INTENT });

  const scheduleRefOf = (scope: { userId?: string; board?: InsightRunBoard } = {}) => ({
    processName: INSIGHT_DAILY_RUN_PROCESS_NAME,
    projectId: PROJECT,
    processKey: scheduleIdOf(scope),
  });

  return {
    ...installed,
    world,
    langy,
    boardReads,
    lwql,
    listedOrganizations,
    scheduleIdOf,
    /** Every outbox message the schedule's process wrote, oldest first. */
    intentsOf: (scope: { userId?: string; board?: InsightRunBoard } = {}) =>
      processStore.findMessagesByRef({ ref: scheduleRefOf(scope) }),
    /** The schedule's process instance: its state, and the wake it has armed. */
    instanceOf: (scope: { userId?: string; board?: InsightRunBoard } = {}) =>
      processStore.findByRef<InsightDailyRunState>({ ref: scheduleRefOf(scope) }),
    /** The organisation's fact that a member left it, as its own pipeline records it. */
    memberRemoved: ({
      userId,
      occurredAt,
      id,
    }: {
      userId: string;
      occurredAt: number;
      id: string;
    }) =>
      storeFact({
        id,
        tenantId: ORGANIZATION,
        occurredAt,
        type: ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
        version: ORGANIZATION_MEMBER_REMOVED_EVENT_VERSION,
        data: { tenantId: ORGANIZATION, organizationId: ORGANIZATION, userId, occurredAt },
      }),
    /** The project's fact that it was archived, as its own pipeline records it. */
    projectArchived: ({ occurredAt, id }: { occurredAt: number; id: string }) =>
      storeFact({
        id,
        tenantId: PROJECT,
        occurredAt,
        type: PROJECT_ARCHIVED_EVENT_TYPE,
        version: PROJECT_ARCHIVED_EVENT_VERSION,
        data: { tenantId: PROJECT, projectId: PROJECT, organizationId: ORGANIZATION, occurredAt },
      }),
    /** Handles the schedule wakes due at `now`, as the wake worker does; answers how many. */
    wakeDue: async ({ now, limit = 20 }: { now: number; limit?: number }) => {
      const manager = new ProcessManagerService({
        definition: buildProcessDefinition(processOf(INSIGHT_DAILY_RUN_PROCESS_NAME).config),
        store: processStore,
      });
      const due = await processStore.findDueWakes({
        now,
        limit,
        processNames: [INSIGHT_DAILY_RUN_PROCESS_NAME],
      });
      for (const wake of due) await manager.handleWake({ wake, now });
      return due.length;
    },
    /** Drops the schedule's armed wake and keeps its state, as a lost wake leaves it. */
    loseWake: async (scope: { userId?: string; board?: InsightRunBoard } = {}) => {
      const ref = scheduleRefOf(scope);
      const instance = await processStore.findByRef({ ref });
      if (!instance) throw new Error("The schedule has no process instance to lose a wake on");
      await processStore.commit({
        ref,
        tenantId: instance.tenantId,
        sourceEventId: null,
        expectedRevision: instance.revision,
        state: instance.state,
        nextWakeAt: null,
        messages: [],
        now: instance.updatedAt,
      });
    },
    /** Carries one reconcile pass out, the way the outbox does for the hourly wake. */
    reconcile: async ({ passAt }: { passAt: number }) => {
      const spec = intentOf({
        processName: INSIGHT_SCHEDULE_RECONCILE_PROCESS_NAME,
        intent: INSIGHT_SCHEDULE_RECONCILE_INTENT,
      });
      await spec.run(spec.schema.parse({ scheduledFor: passAt }), intentContext({ attempt: 1 }));
    },
    /** The reconcile pass's process as the pipeline registered it. */
    reconcileProcess: () => processOf(INSIGHT_SCHEDULE_RECONCILE_PROCESS_NAME).config,
    /** Carries one intent out the way the outbox does, on the attempt named. */
    carryOut: async (payload: unknown, { attempt = 1 }: { attempt?: number } = {}) => {
      const spec = runIntent();
      await spec.run(spec.schema.parse(payload), intentContext({ attempt }));
    },
    /** The types of the events one schedule's stream holds, oldest first. */
    runEventsOf: async (scope: { userId?: string; board?: InsightRunBoard } = {}) => {
      const events = await eventStore.getEvents({
        aggregateId: scheduleIdOf(scope),
        aggregateType: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
        context: { tenantId: createTenantId(PROJECT) },
      });
      return events.map((event) => event.type);
    },
    /** The board each turn-on recorded on one schedule's stream, oldest first. */
    configuredBoardsOf: async (scope: { userId?: string; board?: InsightRunBoard } = {}) => {
      const events = await eventStore.getEvents({
        aggregateId: scheduleIdOf(scope),
        aggregateType: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
        context: { tenantId: createTenantId(PROJECT) },
      });
      return events
        .filter((event) => event.type === INSIGHT_DAILY_RUN_EVENT_TYPES.CONFIGURED)
        .map(({ data }) => z.object({ board: z.unknown() }).parse(data).board);
    },
    /** Every outcome one schedule's stream holds, oldest first: the run, how and why. */
    outcomesOf: async (scope: { userId?: string; board?: InsightRunBoard } = {}) => {
      const events = await eventStore.getEvents({
        aggregateId: scheduleIdOf(scope),
        aggregateType: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
        context: { tenantId: createTenantId(PROJECT) },
      });
      return events
        .filter((event) => event.type === INSIGHT_DAILY_RUN_EVENT_TYPES.RUN_SETTLED)
        .map(({ data }) => insightRunSettledEventDataSchema.parse(data))
        .map(({ runId, outcome, reason }) => ({ runId, outcome, reason }));
    },
  };
}

export type InstalledDailyRuns = Awaited<ReturnType<typeof installDailyRuns>>;
