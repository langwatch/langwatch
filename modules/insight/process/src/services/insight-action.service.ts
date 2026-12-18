import {
  type CommentOnInsightInput,
  InsightActionNotFoundError,
  type InsightActionRun,
  type InsightClicker,
  type InsightCommentSent,
  InsightConversationMissingError,
  type InsightEntry,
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
  commands: Pick<InsightCommandsService, "archiveInsight">;
  langy: InsightLangyChannel;
}>;

/**
 * A card's click and comment: ids and an edited draft in, prompt read from the stored insight.
 * A retried click id answers its first receipt, even once a renewal dropped the action; an
 * empty prompt only marks the insight done.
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
    const accepted = await this.members.langy.findPosted({ projectId, idempotencyKey });
    if (accepted) return { outcome: "sent", ...accepted };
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
    return this.post({
      entry,
      projectId,
      userId,
      clicker,
      text: insightCommentMessage({ title: entry.title, text }),
      idempotencyKey: insightCommentIdempotencyKey({ insightId, clickId }),
      provenance: { origin: "insight-comment", proposedBy: "person" },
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
