import { ValidationError } from "@langwatch/handled-error";
import {
  type FileInsightInput,
  type FileTeamInsightInput,
  type InsightAction,
  type InsightEntry,
  type InsightFilingTurn,
  type InsightRecord,
  type InsightSource,
  type InsightTurnSource,
  insightTurnSourceSchema,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { generate, KSUID_RESOURCES } from "@langwatch/ksuid";
import { nowInstant } from "@langwatch/time";

import type { InsightTurnSourceChannel } from "../channels/insight.channels.ts";
import type { InsightRepository } from "../repositories/insight.repository.ts";
import { checkTeamInsightActions } from "../rules/insight-action.rules.ts";
import type { InsightCommandsService } from "./insight-commands.service.ts";
import type { InsightRolloutService } from "./insight-rollout.service.ts";

/** How many newest insights one inbox read carries: per owner, and per project for the team. */
const INBOX_READ_LIMIT = 500;

const DAY_MS = 86_400_000;

const TEAM_ACTIONS_REFUSED = "An action on this insight breaks a rule, so nothing was filed.";

type InsightServiceMembers = Readonly<{
  insights: InsightRepository;
  commands: InsightCommandsService;
  turnSources: InsightTurnSourceChannel;
  rollout: Pick<InsightRolloutService, "isActionsEnabled">;
}>;

/**
 * One person's inbox and the project's team feed: reads come from the projections and answer
 * only what the reader may read, writes go out as commands. A write answers before the worker
 * folds it, so a filing answers the entry it will become.
 */
export class InsightService {
  private constructor(private readonly members: InsightServiceMembers) {}

  static create(members: InsightServiceMembers): InsightService {
    return new InsightService(members);
  }

  findForReader({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InsightEntry[]> {
    return this.members.insights.findForReader({ projectId, userId, limit: INBOX_READ_LIMIT });
  }

  /** The project's team feed, each insight with this reader's own state. */
  findTeamForReader({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InsightEntry[]> {
    return this.members.insights.findTeamForReader({ projectId, userId, limit: INBOX_READ_LIMIT });
  }

  /** The project's team insights filed from this turn source, kind and ref matched exactly. */
  findBySource({
    projectId,
    source,
  }: {
    projectId: string;
    source: InsightTurnSource;
  }): Promise<InsightRecord[]> {
    return this.members.insights.findTeamBySource({ projectId, turnSource: source });
  }

  async file({ userId, ...input }: FileInsightInput & { userId: string }): Promise<InsightEntry> {
    const occurredAt = nowInstant().epochMilliseconds;
    const filed = {
      insightId: generate(KSUID_RESOURCES.INSIGHT).toString(),
      title: input.title,
      body: input.body,
      tone: input.tone,
      topic: input.topic ?? null,
      validDays: input.validDays,
      lwql: input.lwql ?? null,
      replay: input.replay ?? null,
      source: input.source ?? null,
      board: input.board ?? null,
      // A member's own filing; the scheduled run will be the one to say "run", and to name an
      // owner who filed nothing.
      filedVia: "chat" as const,
      // A person's filing is theirs, whatever its arguments asked (ADR-006, decision 12).
      audience: "person" as const,
      ownerUserId: userId,
      filedByUserId: userId,
      // Only a run names its finding; a saved answer is matched by nothing.
      findingKey: null,
      // Only a run proposes what the card offers.
      actions: [],
      draft: null,
      turnSource: null,
    };
    const { insightId, ...entry } = filed;
    await this.members.commands.fileInsight({ tenantId: input.projectId, occurredAt, ...filed });
    // The owner filed it themselves, so they have seen it: it must not light their own bell.
    await this.members.commands.markInsightSeen({
      tenantId: input.projectId,
      occurredAt,
      insightId,
      userId,
    });
    return {
      id: insightId,
      ...entry,
      filedAt: occurredAt,
      renewedAt: null,
      seenAt: occurredAt,
      archivedAt: null,
      keptAt: null,
      postponedUntil: null,
    };
  }

  /**
   * A team Langy turn's filing: the project's, nobody's, and nobody has seen it. Its turn source
   * is read from the turn, and one already filed with it is renewed instead (ADR-006, 15).
   */
  async fileForTeam({
    turn,
    actions: proposed = [],
    ...input
  }: FileTeamInsightInput): Promise<InsightRecord> {
    const { projectId } = input;
    const checked = checkTeamInsightActions({ actions: proposed, tone: input.tone });
    // `fieldErrors` is read by the model behind Langy's team filing tool, to fix them and refile.
    if (!checked.ok) {
      throw new ValidationError(TEAM_ACTIONS_REFUSED, {
        meta: { fieldErrors: checked.faults, formErrors: [TEAM_ACTIONS_REFUSED] },
      });
    }
    const { actions: minted } = checked;
    // Checked whatever the flag, so the model gets the same answer; stored only while it is on.
    const actionsEnabled = await this.members.rollout.isActionsEnabled({ projectId });
    const occurredAt = nowInstant().epochMilliseconds;
    const [turnSource = null] = await this.knownTurnSources({ projectId, turn });
    // A press posts where its insight's source talks, so a team insight's is its own turn's.
    const source: InsightSource = { conversationId: turn.conversationId, messageId: turn.turnId };
    const [repeated] =
      turnSource === null
        ? []
        : await this.members.insights.findTeamBySource({ projectId, turnSource });
    if (repeated) {
      const actions = actionsEnabled ? minted : null;
      return this.renewForTeam({ repeated, input, actions, source, occurredAt });
    }
    const filed = {
      insightId: generate(KSUID_RESOURCES.INSIGHT).toString(),
      title: input.title,
      body: input.body,
      tone: input.tone,
      topic: input.topic ?? null,
      validDays: input.validDays,
      lwql: input.lwql ?? null,
      replay: input.replay ?? null,
      source,
      board: input.board ?? null,
      filedVia: "chat" as const,
      audience: "team" as const,
      ownerUserId: null,
      filedByUserId: null,
      findingKey: null,
      // With the flag off a team filing stores no card, as a run's does.
      actions: actionsEnabled ? minted : [],
      draft: null,
      turnSource,
    };
    await this.members.commands.fileInsight({ tenantId: projectId, occurredAt, ...filed });
    const { insightId, ...record } = filed;
    return { id: insightId, ...record, filedAt: occurredAt, renewedAt: null };
  }

  /** One insight the reader owns; another person's answers `insight_not_found`. */
  getForReader(scope: {
    projectId: string;
    insightId: string;
    userId: string;
  }): Promise<InsightEntry> {
    return this.members.insights.getForReader(scope);
  }

  /**
   * Only what this reader owns or the team's and they have not seen yet goes out, so another
   * person's id is skipped like an id no insight has.
   */
  async markSeen({
    projectId,
    userId,
    insightIds,
  }: {
    projectId: string;
    userId: string;
    insightIds: readonly string[];
  }): Promise<void> {
    const wanted = new Set(insightIds);
    const readable = [
      ...(await this.findForReader({ projectId, userId })),
      ...(await this.findTeamForReader({ projectId, userId })),
    ];
    const unseen = readable.filter((entry) => wanted.has(entry.id) && entry.seenAt === null);
    const occurredAt = nowInstant().epochMilliseconds;
    await Promise.all(
      unseen.map((entry) =>
        this.members.commands.markInsightSeen({
          tenantId: projectId,
          occurredAt,
          insightId: entry.id,
          userId,
        }),
      ),
    );
  }

  /** Owner only: `getForReader` refuses another person's insight as it does an unknown id. */
  async archive(scope: { projectId: string; insightId: string; userId: string }): Promise<void> {
    await this.members.insights.getForReader(scope);
    await this.members.commands.archiveInsight(this.readerAct(scope));
  }

  async keep(scope: { projectId: string; insightId: string; userId: string }): Promise<void> {
    await this.members.insights.getForReader(scope);
    await this.members.commands.keepInsight(this.readerAct(scope));
  }

  /** The date is the server's, so a postponement means the same days whoever's clock asked. */
  async postpone({ days, ...scope }: PostponeInsightInput & { userId: string }): Promise<void> {
    await this.members.insights.getForReader(scope);
    const act = this.readerAct(scope);
    await this.members.commands.postponeInsight({ ...act, until: act.occurredAt + days * DAY_MS });
  }

  /**
   * The words, validity, window and actions of the repeat, on the same id. As in a run's renewal,
   * its actions, none included, replace the old ones; null (the flag off) keeps the stored card.
   * Title, query and members' state stay.
   */
  private async renewForTeam({
    repeated,
    input,
    actions,
    source,
    occurredAt,
  }: {
    repeated: InsightRecord;
    input: FileInsightInput;
    actions: InsightAction[] | null;
    source: InsightSource;
    occurredAt: number;
  }): Promise<InsightRecord> {
    const renewed = {
      body: input.body,
      tone: input.tone,
      validDays: input.validDays,
      replay: repeated.lwql === null ? null : (input.replay ?? repeated.replay),
      source,
    };
    await this.members.commands.renewInsight({
      tenantId: input.projectId,
      occurredAt,
      insightId: repeated.id,
      ...renewed,
      actions,
      draft: null,
    });
    const card = actions === null ? {} : { actions, draft: null };
    return { ...repeated, ...renewed, ...card, renewedAt: occurredAt };
  }

  /** The turn's sources insight knows the kind and shape of; any other is no source. */
  private async knownTurnSources({
    projectId,
    turn,
  }: {
    projectId: string;
    turn: InsightFilingTurn;
  }): Promise<InsightTurnSource[]> {
    const sources = await this.members.turnSources.findTurnSource({ projectId, ...turn });
    return sources.flatMap((each) => {
      const parsed = insightTurnSourceSchema.safeParse(each);
      return parsed.success ? [parsed.data] : [];
    });
  }

  private readerAct({
    projectId,
    insightId,
    userId,
  }: {
    projectId: string;
    insightId: string;
    userId: string;
  }) {
    return { tenantId: projectId, occurredAt: nowInstant().epochMilliseconds, insightId, userId };
  }
}
