import { HandledError, ValidationError } from "@langwatch/handled-error";
import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_STATUS,
  LANGY_CONVERSATION_VISIBILITY,
  LangyConversationNotFoundError,
  LangyConversationNotOwnedError,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, Temporal } from "@langwatch/time";

import type { LangyConversationCommands } from "../../../eventing/langy-conversation.commands.ts";
import type { LangyConversationRepository } from "../../../repositories/langy-conversation-projection.repository.ts";
import {
  type LangyMessageRepository,
  type LangyMessageRow,
} from "../../../repositories/langy-message.repository.ts";
import {
  adoptConversationId,
  type ConversationDetail,
} from "../../../rules/langy-conversation-shape.rules.ts";
import { mintRunToken } from "../../../rules/langy-frame-auth.rules.ts";
import {
  type AskTeam,
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
} from "../../../services/langy-team-read-gate.service.ts";
import type { LangyConversationRuntime } from "./langy-conversation.service.ts";

const logger = createLogger("langwatch:langy:conversation-lifecycle");

/**
 * A conversation's own life: created, adopted under a caller-chosen id, forked, renamed,
 * shared, archived, and cleared in bulk for one person.
 */
type LangyConversationLifecycleOptions = {
  repository: LangyConversationRepository;
  commands: LangyConversationCommands;
  messages: LangyMessageRepository;
  runtime: LangyConversationRuntime;
  /** The owning service's reads, so a lifecycle write sees the same visibility as a read. */
  getById: (input: {
    id: string;
    projectId: string;
    userId: string;
  }) => Promise<ConversationDetail>;
  findByIdVisible: (input: {
    id: string;
    projectId: string;
    userId: string;
  }) => Promise<ConversationDetail | null>;
  /** The release, then live membership: only a team member writes in a team conversation. */
  askTeam: (input: { projectId: string; userId: string }) => Promise<LangyTeamReadAnswer>;
};

/** Where a send lands: an existing conversation says its visibility; a new one has none yet. */
export type LangyEnsuredConversation = {
  id: string;
  isNew: boolean;
  visibility?: LangyConversationVisibility;
};

export class LangyConversationLifecycleService {
  static create(deps: LangyConversationLifecycleOptions): LangyConversationLifecycleService {
    return new LangyConversationLifecycleService(deps);
  }

  private constructor(private readonly deps: LangyConversationLifecycleOptions) {}

  /**
   * Resolves conversation id for a chat turn without writing (created by first message_recorded).
   * adoptUnknownId: an unknown id is ADOPTED rather than minted, for scenario run stability.
   * An existing conversation says whether it is team, so the turn can refuse if it then vanishes.
   */
  async ensureConversation({
    projectId,
    userId,
    conversationId,
    adoptUnknownId = false,
    team = () => this.deps.askTeam({ projectId, userId }),
  }: {
    projectId: string;
    userId: string;
    conversationId?: string | null;
    adoptUnknownId?: boolean;
    /** The turn's one team answer (ADR-232); absent, the gate is asked here. */
    team?: AskTeam;
  }): Promise<LangyEnsuredConversation> {
    if (!conversationId) {
      return { id: this.deps.runtime.generateId("conversation"), isNew: true };
    }

    // Resolve straight from the repo (not the share-aware getById): visibility
    // of a shared conversation does not grant continuation rights.
    const ownership = await this.deps.repository.findOwnership({
      id: conversationId,
      projectId,
      userId,
    });
    if (ownership === "owned") {
      const visibility = LANGY_CONVERSATION_VISIBILITY.PRIVATE;
      return { id: conversationId, isNew: false, visibility };
    }

    if (ownership === "owned_team" || ownership === "other_team") {
      // Asked on every send; anything but a clear yes, a failed read included, gets the answer a
      // missing id gets, so a refusal never tells a team conversation from no conversation.
      const answer = await team().catch((error: unknown) => {
        logger.warn({ error, projectId, conversationId }, "team gate failed; refusing the send");
        return null;
      });
      if (answer !== LANGY_TEAM_READ.MEMBER) {
        throw new LangyConversationNotFoundError(conversationId);
      }
      // Every current team member posts, not only its starter (ADR-232 decision 9).
      return { id: conversationId, isNew: false, visibility: LANGY_CONVERSATION_VISIBILITY.TEAM };
    }

    if (ownership === "other") {
      throw new LangyConversationNotOwnedError(conversationId);
    }

    if (adoptUnknownId) {
      return adoptConversationId(conversationId, ownership);
    }

    // Archived / never existed: mint a fresh id — a stale id is legitimate
    // client state, unlike one owned by another user.
    return { id: this.deps.runtime.generateId("conversation"), isNew: true };
  }

  /**
   * Explicitly creates a conversation (`conversation_started`), seeding the
   * owner and optional title. Idempotent on the conversation
   * (`${tenantId}:${conversationId}:created`), so a retry collapses to one event.
   */
  async createConversation({
    projectId,
    userId,
    conversationId,
    title,
    runToken,
  }: {
    projectId: string;
    userId: string;
    conversationId?: string;
    title?: string | null;
    /**
     * The per-conversation runToken (`streaming/langyFrameAuth.ts`): stashed in
     * the turn handoff since dispatch reads it from there, not operational
     * state, which may not have consumed the creation event yet.
     */
    runToken?: string;
  }): Promise<{ id: string }> {
    const resolvedConversationId = conversationId ?? this.deps.runtime.generateId("conversation");
    await this.deps.commands.createConversation({
      tenantId: projectId,
      occurredAt: this.deps.runtime.now(),
      conversationId: resolvedConversationId,
      userId,
      title: title ?? null,
      runToken: runToken ?? mintRunToken(),
    });

    return { id: resolvedConversationId };
  }

  /**
   * Branches a visible conversation into a fresh one owned by the caller.
   * Source projection is read once at command time; the new aggregate is
   * self-contained, so replay never needs the source to still exist.
   */
  async forkById({
    id,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<{
    conversation: ConversationDetail;
    messages: LangyMessageRow[];
  }> {
    const source = await this.deps.getById({ id, projectId, userId });
    if (source.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) {
      // A private copy would keep team content past membership: ADR-232 open question 5.
      const message = "A team conversation cannot be forked.";
      throw new ValidationError(message, { meta: { conversationId: id, message } });
    }
    const sourceMessages = await this.deps.messages.findAllByConversation({
      conversationId: id,
      projectId,
    });

    const conversationId = this.deps.runtime.generateId("conversation");
    const title = `${source.title?.trim() || "Untitled chat"} (fork)`;
    const startedAt = this.deps.runtime.now();

    await this.deps.commands.forkConversation({
      tenantId: projectId,
      occurredAt: startedAt,
      conversationId,
      sourceConversationId: id,
      userId,
      title,
      runToken: mintRunToken(),
      // The copy holds the run's unvetted history, so its turns keep the run's limits.
      ...(source.origin === LANGY_CONVERSATION_ORIGIN.RUN ? { origin: source.origin } : {}),
    });

    const importedMessages = await this.importMessages({
      projectId,
      conversationId,
      sourceConversationId: id,
      sourceMessages,
      startedAt,
    });

    const lastActivityAt = Temporal.Instant.fromEpochMilliseconds(
      startedAt + sourceMessages.length,
    );

    return {
      conversation: {
        id: conversationId,
        title,
        isShared: false,
        isOwn: true,
        origin: source.origin,
        // Only a private conversation forks, into one that is the caller's own.
        visibility: LANGY_CONVERSATION_VISIBILITY.PRIVATE,
        access: LANGY_CONVERSATION_ACCESS.OPEN,
        lastActivityAt,
        messageCount: importedMessages.length,
        status: LANGY_CONVERSATION_STATUS.IDLE,
        // An import runs no turn — there is nothing in flight to stop.
        currentTurnId: null,
        lastError: null,
        // No turn ran here yet, so the fork carries no model of its own and
        // the composer falls back to the resolved default.
        lastModel: null,
        // The fork's projection has not landed yet, so there is no snapshot
        // position to seed from — the client folds from the start.
        eventCursor: null,
        ownerUserId: userId,
      },
      messages: importedMessages,
    };
  }

  /** Replays each source message into the fork, one tick after the last, in source order. */
  private async importMessages({
    projectId,
    conversationId,
    sourceConversationId,
    sourceMessages,
    startedAt,
  }: {
    projectId: string;
    conversationId: string;
    sourceConversationId: string;
    sourceMessages: LangyMessageRow[];
    startedAt: number;
  }): Promise<LangyMessageRow[]> {
    const imported: LangyMessageRow[] = [];
    for (const [index, sourceMessage] of sourceMessages.entries()) {
      const messageId = this.deps.runtime.generateId("message");
      const occurredAt = startedAt + index + 1;
      await this.deps.commands.importMessage({
        tenantId: projectId,
        occurredAt,
        conversationId,
        sourceConversationId,
        sourceMessageId: sourceMessage.id,
        messageId,
        role: sourceMessage.role,
        parts: sourceMessage.parts,
      });
      imported.push({
        id: messageId,
        role: sourceMessage.role,
        parts: sourceMessage.parts,
        createdAt: Temporal.Instant.fromEpochMilliseconds(occurredAt),
      });
    }
    return imported;
  }

  /**
   * Per-conversation `runToken` (`streaming/langyFrameAuth.ts`), or null when
   * none exists. READ ONLY server-side — the worker-provisioning path injects
   * it and the relay verifies stream frames with it, same posture as the handoff token.
   */
  async findRunToken({
    projectId,
    conversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<string | null> {
    return this.deps.repository
      .getResumeState({ projectId, conversationId })
      .then((state) => state.runToken)
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "langy_conversation_not_found") {
          return null;
        }
        throw error;
      });
  }

  async deleteById({
    id,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<boolean> {
    const conv = await this.deps.findByIdVisible({ id, projectId, userId });
    // Only the owner may archive a private conversation; a team one belongs to the team.
    if (!conv?.isOwn || conv.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) {
      return false;
    }

    await this.deps.commands.archiveConversation({
      tenantId: projectId,
      occurredAt: this.deps.runtime.now(),
      conversationId: id,
    });

    return true;
  }

  async updateById({
    id,
    projectId,
    userId,
    title,
    isShared,
  }: {
    id: string;
    projectId: string;
    userId: string;
    title?: string | null;
    isShared?: boolean;
  }): Promise<ConversationDetail> {
    const conv = await this.deps.findByIdVisible({ id, projectId, userId });
    if (!conv?.isOwn) {
      // A shared conversation is visible but not editable by a non-owner; we do
      // not leak that distinction — both read as "not found" to the caller.
      throw new LangyConversationNotFoundError(id);
    }

    if (isShared === true && conv.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) {
      // Every team member already reads it; sharing would only widen it (ADR-232 decision 3).
      const message = "A team conversation cannot be shared.";
      throw new ValidationError(message, { meta: { conversationId: id, message } });
    }

    if (title === undefined && isShared === undefined) {
      return conv;
    }

    await this.deps.commands.updateConversationMetadata({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      conversationId: id,
      ...(title !== undefined ? { title } : {}),
      ...(isShared !== undefined ? { isShared, sharedById: isShared ? userId : null } : {}),
    });

    // Optimistic echo: the fold is written asynchronously, so return the
    // caller's intended state rather than a possibly-stale re-read.
    return {
      ...conv,
      title: title !== undefined ? title : conv.title,
      isShared: isShared !== undefined ? isShared : conv.isShared,
    };
  }

  /** Archives the person's own private and shared conversations; team ones stay with the team. */
  async clearAllForUser({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<{ deletedCount: number }> {
    const ids = await this.deps.repository.findActiveOwnedIds({ projectId, userId });
    const now = this.deps.runtime.now();
    await Promise.all(
      ids.map((conversationId) =>
        this.deps.commands.archiveConversation({
          tenantId: projectId,
          occurredAt: now,
          conversationId,
        }),
      ),
    );

    return { deletedCount: ids.length };
  }
}
