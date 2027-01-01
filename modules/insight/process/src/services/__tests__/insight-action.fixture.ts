/**
 * A card's click and comment over the memory tier: the real insight pipeline and repositories,
 * and Langy's memory twin, which a test makes busy by hand. Shared by the action service's tests.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import {
  createTenantId,
  EventSourcing,
  InMemoryProcessStore,
  type StateProjectionStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  deriveInsightInbox,
  INSIGHT_AGGREGATE_TYPE,
  INSIGHT_EVENT_TYPES,
  insightActedEventDataSchema,
  type InsightAction,
  type InsightClicker,
  type InsightFiledEventData,
} from "@langwatch/insight-contract";
import { generate, KSUID_RESOURCES } from "@langwatch/ksuid";
import { nowInstant } from "@langwatch/time";

import type {
  InsightLangyChannel,
  InsightTurnSourceChannel,
} from "../../channels/insight.channels.ts";
import { MemoryInsightTurnSourceChannel } from "../../channels/memory/memory.insight-turn-source.channel.ts";
import type { InsightDailyScheduleState } from "../../eventing/insight-daily-schedule.projection.ts";
import { buildInsightPipeline } from "../../eventing/insight.pipeline.ts";
import { MemoryInsightRepositories } from "../../repositories/memory/memory.insight.repositories.ts";
import { dailyScheduleId } from "../../rules/insight-daily-run.rules.ts";
import { InsightActionService } from "../insight-action.service.ts";
import { InsightCommandsService } from "../insight-commands.service.ts";
import { InsightReactionService } from "../insight-reaction.service.ts";
import { InsightService } from "../insight.service.ts";

export const PROJECT = "project-1";
export const OWNER = "user-owner";
export const OTHER = "user-other";
export const TITLE = "Checkout errors doubled";
export const ACTION_FRAMING = `I approved this action Langy proposed on the insight "${TITLE}". Langy's proposal:`;
export const BOARD = { id: "dashboard-1", name: "Checkout", widget: null };
export const SOURCE = { conversationId: "conversation-filed", messageId: "message-1" };
export const SCHEDULE_CONVERSATION = "conversation-schedule";
/** The team conversation a team Langy turn ran in, and so where its insight's posts go. */
export const TEAM_CONVERSATION = "conversation-team";
export const MEMBER_A = "user-member-a";
export const MEMBER_B = "user-member-b";
export const CLICKER: InsightClicker = {
  userId: OWNER,
  name: "Owner",
  email: "owner@example.com",
};

export const FIX_IT: InsightAction = {
  id: "a_0000000001",
  label: "Fix it",
  prompt: "Roll back the deploy",
};
export const NOT_NEEDED: InsightAction = { id: "a_0000000002", label: "Not needed", prompt: "" };
export const ROLL_BACK: InsightAction = {
  id: "a_0000000003",
  label: "Roll back",
  prompt: "Roll back to yesterday's build",
};

const opened: EventSourcing[] = [];

/** Closes every world a test opened; each test file calls it after each test. */
export async function closeWorlds(): Promise<void> {
  await Promise.all(opened.splice(0).map((eventing) => eventing.close()));
}

/**
 * One project over the memory tier, with Langy answering through the given channel, and a turn's
 * source read through the given one (Langy's memory twin unless a test names the stub). Card
 * actions are on unless a test answers `isActionsEnabled` itself.
 */
export function world({
  langy,
  turnSources = MemoryInsightTurnSourceChannel.create(),
  isActionsEnabled = async () => true,
}: {
  langy: InsightLangyChannel;
  turnSources?: InsightTurnSourceChannel;
  isActionsEnabled?: () => Promise<boolean>;
}) {
  const repositories = MemoryInsightRepositories.create();
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  opened.push(eventing);
  const commands = InsightCommandsService.create();
  commands.connect(
    eventing.register(
      buildInsightPipeline({
        insightStore: repositories.insightProjection,
        readerStore: repositories.insightReaderProjection,
        retention: { resolve: () => Promise.resolve(null) },
      }),
    ).commands,
  );
  const inbox = InsightService.create({
    insights: repositories.insights,
    commands,
    turnSources,
    rollout: { isActionsEnabled },
  });
  const reactions = InsightReactionService.create({ insights: repositories.insights });
  const eventsOf = (insightId: string) =>
    eventStore.getEvents({
      aggregateId: insightId,
      aggregateType: INSIGHT_AGGREGATE_TYPE,
      context: { tenantId: createTenantId(PROJECT) },
    });
  const actions = InsightActionService.create({
    insights: repositories.insights,
    schedules: repositories.dailySchedules,
    commands,
    langy,
  });

  return {
    actions,
    inbox,
    reactions,
    /** Files a team insight from a team turn in the team conversation, with the same card. */
    fileTeam: async (card: Partial<InsightFiledEventData> = {}): Promise<string> => {
      const insightId = generate(KSUID_RESOURCES.INSIGHT).toString();
      await commands.fileInsight({
        tenantId: PROJECT,
        occurredAt: nowInstant().epochMilliseconds,
        insightId,
        title: TITLE,
        body: "Checkout errors doubled overnight.",
        tone: "bad",
        topic: null,
        validDays: 7,
        lwql: null,
        replay: null,
        source: { conversationId: TEAM_CONVERSATION, messageId: "turn-team-1" },
        board: null,
        filedVia: "chat",
        audience: "team",
        ownerUserId: null,
        filedByUserId: null,
        findingKey: null,
        actions: [FIX_IT, NOT_NEEDED],
        draft: null,
        turnSource: null,
        ...card,
      });
      return insightId;
    },
    /** The types of the events one insight's stream holds, oldest first. */
    eventTypesOf: async (insightId: string) =>
      (await eventsOf(insightId)).map((event) => event.type),
    /** Every lw.insight.acted one insight's stream holds, oldest first, as a read dedupes them. */
    actedOf: async (insightId: string) =>
      (await eventsOf(insightId))
        .filter((event) => event.type === INSIGHT_EVENT_TYPES.ACTED)
        .map((event) => insightActedEventDataSchema.parse(event.data)),
    /** Files an insight as a run does, for the owner, holding "Fix it" and "Not needed". */
    file: async (card: Partial<InsightFiledEventData> = {}): Promise<string> => {
      const insightId = generate(KSUID_RESOURCES.INSIGHT).toString();
      await commands.fileInsight({
        tenantId: PROJECT,
        occurredAt: nowInstant().epochMilliseconds,
        insightId,
        title: TITLE,
        body: "Checkout errors doubled overnight.",
        tone: "bad",
        topic: null,
        validDays: 7,
        lwql: null,
        replay: null,
        source: SOURCE,
        board: BOARD,
        filedVia: "run",
        audience: "person",
        ownerUserId: OWNER,
        filedByUserId: null,
        findingKey: null,
        actions: [FIX_IT, NOT_NEEDED],
        draft: null,
        turnSource: null,
        ...card,
      });
      return insightId;
    },
    /** A later run that found it still true, with the actions it proposes now. */
    renew: async ({
      insightId,
      actions: renewed,
    }: {
      insightId: string;
      actions: InsightAction[];
    }) =>
      commands.renewInsight({
        tenantId: PROJECT,
        occurredAt: nowInstant().epochMilliseconds + 1,
        insightId,
        body: "Checkout errors are still doubled.",
        tone: "bad",
        validDays: 7,
        replay: null,
        source: SOURCE,
        actions: renewed,
        draft: null,
      }),
    /** The owner's daily run on the board, whose first settled run talked in this conversation. */
    scheduleTalksIn: (conversationId: string) =>
      storeSchedule({ store: repositories.dailyScheduleProjection, conversationId }),
    folderOf: async (insightId: string) => {
      const entries = await inbox.findForReader({ projectId: PROJECT, userId: OWNER });
      const folders = deriveInsightInbox({ entries, now: nowInstant().epochMilliseconds });
      return (["inbox", "postponed", "stale", "archived"] as const).find((folder) =>
        folders[folder].some((entry) => entry.id === insightId),
      );
    },
  };
}

async function storeSchedule({
  store,
  conversationId,
}: {
  store: StateProjectionStore<InsightDailyScheduleState>;
  conversationId: string;
}): Promise<void> {
  const now = nowInstant().epochMilliseconds;
  const state: InsightDailyScheduleState = {
    userId: OWNER,
    boardKind: "dashboard",
    boardId: BOARD.id,
    boardName: BOARD.name,
    state: "on",
    offReason: null,
    hour: null,
    timezone: null,
    maxInsights: null,
    instructions: null,
    lastRunId: null,
    lastRunAt: null,
    lastRunOutcome: null,
    lastRunReason: null,
    lastRunFiled: null,
    lastRunRenewed: null,
    lastRunConversationId: conversationId,
    conversationId,
    consecutiveSkips: 0,
    skipStreakSlot: null,
  };
  const scheduleId = dailyScheduleId({
    projectId: PROJECT,
    userId: OWNER,
    board: { kind: "dashboard", id: BOARD.id },
  });
  await store.store(
    {
      state,
      cursor: { acceptedAt: now, eventId: "event-settled" },
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
      version: "2026-12-18",
    },
    { aggregateId: scheduleId, tenantId: createTenantId(PROJECT) },
  );
}

export const click = (insightId: string, action: InsightAction, clickId: string) => ({
  projectId: PROJECT,
  insightId,
  actionId: action.id,
  clickId,
  userId: OWNER,
  clicker: CLICKER,
});
