import {
  type CommentOnInsightInput,
  type InsightActedKind,
  InsightActionNotFoundError,
  type InsightActionRun,
  type InsightClicker,
  type InsightCommentSent,
  InsightConversationMissingError,
  type InsightEntry,
  InsightTeamTurnUnavailableError,
  type RunInsightActionInput,
} from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";

import type {
  InsightLangyChannel,
  InsightLangyPostProvenance,
} from "../channels/insight.channels.ts";
import type { InsightDailyScheduleRepository } from "../repositories/insight-daily-schedule.repository.ts";
import type { InsightRepository } from "../repositories/insight.repository.ts";
import {
  insightActionIdempotencyKey,
  insightActionMessage,
  insightCommentIdempotencyKey,
  insightCommentMessage,
} from "../rules/insight-action.rules.ts";
import type { InsightCommandsService } from "./insight-commands.service.ts";

type Clicked = { userId: string; clicker: InsightClicker };

type InsightActionMembers = Readonly<{
  insights: Pick<InsightRepository, "getForReader">;
  schedules: Pick<InsightDailyScheduleRepository, "findConversation">;
  commands: Pick<InsightCommandsService, "archiveInsight" | "actOnInsight">;
  langy: InsightLangyChannel;
}>;

/**
 * A card's click and comment, prompt read from the stored insight. A retried click id answers its
 * first receipt, even once a renewal dropped the action; an empty prompt only marks it done. A team
 * card's post waits for the team's turn as the member's act (ADR-006, decisions 13 and 14).
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
export class InsightActionService {
  private constructor(private readonly members: InsightActionMembers) {}

  static create(members: InsightActionMembers): InsightActionService {
    return new InsightActionService(members);
  }

  async run({
    projectId,
    insightId,
    actionId,
    clickId,
    editedDraft,
    userId,
    clicker,
  }: RunInsightActionInput & Clicked): Promise<InsightActionRun> {
    const entry = await this.members.insights.getForReader({ projectId, insightId, userId });
    const idempotencyKey = insightActionIdempotencyKey({ insightId, actionId, clickId });
    const acted = { entry, projectId, userId, actionId, clickId, kind: "action" } as const;
    const accepted = await this.members.langy.findPosted({ projectId, idempotencyKey });
    if (accepted) {
      // A retry after a lost write still records the act; the click keys it, so only once.
      await this.recordActed(acted);
      return { outcome: "sent", ...accepted };
    }
    const action = entry.actions.find(({ id }) => id === actionId);
    if (!action) throw new InsightActionNotFoundError({ insightId, actionId });
    if (action.prompt === "") {
      await this.members.commands.archiveInsight({
        tenantId: projectId,
        occurredAt: nowInstant().epochMilliseconds,
        insightId,
        userId,
      });
      return { outcome: "dismissed" };
    }
    await this.assertTeamTurnAvailable({ entry, projectId });
    const sent = await this.post({
      entry,
      projectId,
      userId,
      clicker,
      text: insightActionMessage({
        title: entry.title,
        prompt: action.prompt,
        draft: entry.draft,
        editedDraft,
      }),
      idempotencyKey,
      provenance: { origin: "insight-action", proposedBy: "langy" },
    });
    await this.recordActed(acted);
    return { outcome: "sent", ...sent };
  }

  async comment({
    projectId,
    insightId,
    clickId,
    text,
    userId,
    clicker,
  }: CommentOnInsightInput & Clicked): Promise<InsightCommentSent> {
    const entry = await this.members.insights.getForReader({ projectId, insightId, userId });
    await this.assertTeamTurnAvailable({ entry, projectId });
    const sent = await this.post({
      entry,
      projectId,
      userId,
      clicker,
      text: insightCommentMessage({ title: entry.title, text }),
      idempotencyKey: insightCommentIdempotencyKey({ insightId, clickId }),
      provenance: { origin: "insight-comment", proposedBy: "person" },
    });
    await this.recordActed({ entry, projectId, userId, actionId: null, clickId, kind: "comment" });
    return sent;
  }

  /**
   * Any member reads a team card, so a post on one is refused while no team turn would answer
   * it; a personal card posts as before.
   */
  private async assertTeamTurnAvailable({
    entry,
    projectId,
  }: {
    entry: InsightEntry;
    projectId: string;
  }): Promise<void> {
    if (entry.audience !== "team") return;
    const available = await this.members.langy.isTeamTurnAvailable({ projectId });
    if (!available) throw new InsightTeamTurnUnavailableError();
  }

  /** A member's press or comment on a team card, for the team's reactions; a personal one isn't. */
  private async recordActed({
    entry,
    projectId,
    userId,
    actionId,
    clickId,
    kind,
  }: {
    entry: InsightEntry;
    projectId: string;
    userId: string;
    actionId: string | null;
    clickId: string;
    kind: InsightActedKind;
  }): Promise<void> {
    if (entry.audience !== "team") return;
    await this.members.commands.actOnInsight({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      insightId: entry.id,
      userId,
      actionId,
      clickId,
      kind,
    });
  }

  private async post({
    entry,
    projectId,
    userId,
    clicker,
    text,
    idempotencyKey,
    provenance,
  }: Clicked & {
    entry: InsightEntry;
    projectId: string;
    text: string;
    idempotencyKey: string;
    provenance: InsightLangyPostProvenance;
  }): Promise<InsightCommentSent> {
    const { status, turnId, conversationId } = await this.members.langy.postAsMember({
      projectId,
      conversationId: await this.conversationOf({ entry, projectId, userId }),
      session: { user: { id: clicker.userId, name: clicker.name, email: clicker.email } },
      text,
      idempotencyKey,
      provenance,
    });
    return { status, turnId, conversationId };
  }

  /**
   * A run's insight posts where its schedule talks to Langy; any insight falls back to its
   * source.
   */
  private async conversationOf({
    entry,
    projectId,
    userId,
  }: {
    entry: InsightEntry;
    projectId: string;
    userId: string;
  }): Promise<string> {
    const scheduled =
      entry.filedVia === "run" && entry.board !== null
        ? await this.members.schedules.findConversation({
            projectId,
            userId,
            boardPointerId: entry.board.id,
          })
        : null;
    const conversationId = scheduled ?? entry.source?.conversationId ?? null;
    if (conversationId === null) throw new InsightConversationMissingError(entry.id);
    return conversationId;
  }
}
