import {
  createTenantId,
  REHYDRATION_WINDOW_MS,
  type StateProjectionStore,
} from "@langwatch/eventing";
import {
  cursorHasReachedEvent,
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_TURN_EVENT_TYPES,
  type LangyConversationTurnData,
  makeConversationTurnKey,
  type LangyConversationTurnWireEvent,
  type LangyEventCursor,
  type LangyLocalRecord,
  langyConversationTurnEventSchema,
  LangyConversationNotFoundError,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import type { LangyConversationProcessingEvent } from "../../../eventing/langy-conversation-state.projection.ts";
import type {
  LangyConversationListCursor,
  LangyConversationRepository,
} from "../../../repositories/langy-conversation-projection.repository.ts";
import {
  foldWaitTurns,
  lastWorkspaceConnection,
  deriveLangyListOrderAt,
  recordWaitsOf,
  toDetail,
  type ConversationDetail,
  type ConversationListItem,
  type ConversationListPage,
} from "../../../rules/langy-conversation-shape.rules.ts";
import {
  pickLatestControlRequest,
  type LatestControlRequestReading,
} from "../../../rules/langy-local-control-request-state.rules.ts";
import {
  type AskTeam,
  type LangyTeamReadAnswer,
  type LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import { LangyConversationListRowsService } from "./langy-conversation-list-rows.service.ts";
import {
  LangyConversationTeamViewService,
  type ShownRow,
} from "./langy-conversation-team-view.service.ts";
import type {
  LangyConversationEventsReader,
  LangyConversationRuntime,
} from "./langy-conversation.service.ts";

/**
 * Hard ceiling on one tail response — a conversation's whole event set is
 * inherently small, so hitting it means something is wrong. The client gets
 * a truncated flag and resumes from the cursor; we log rather than silently cap.
 */
const CONVERSATION_EVENT_TAIL_LIMIT = 1_000;

/**
 * How long a read waits out the dispatch window (accept -> projection row).
 * 1.5s was not enough: a cold-worker wake takes longer than the projector's
 * usual latency, so the read arrived before the row and reported false absence.
 */
const DISPATCH_LAG_ATTEMPTS = 12;
const DISPATCH_LAG_RETRY_MS = 400;
/**
 * Lookback for the event-log evidence read: well past the dispatch budget, so an
 * in-flight create is caught, yet bounded so a long FOREIGN conversation costs no
 * more than an absent id (no timing oracle, CWE-208).
 */
const DISPATCH_EVIDENCE_WINDOW_MS = 5 * 60 * 1000;
/**
 * No-evidence attempts before giving up. Non-zero because the admission receipt and
 * the queued append both trail the send; one shared exit for absent, foreign and
 * archived ids, so an invisible id never answers on a different clock than a missing one.
 */
const DISPATCH_EVIDENCE_GRACE_ATTEMPTS = 3;

const conversationServiceLogger = createLogger("langwatch:langy:conversation-service");

/**
 * Whether the caller will see the row once the fold lands it, by the fold's rules:
 * first started/forked/message_recorded names the owner (message_imported never does),
 * latest metadata decides shared, archive is terminal. Only meaningful for a NON-EMPTY log.
 */
function eventLogSaysVisible(
  events: readonly LangyConversationProcessingEvent[],
  userId: string,
): boolean {
  let owner: string | null = null;
  let isShared = false;
  for (const event of events) {
    if (
      event.type === LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED ||
      event.type === LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_FORKED ||
      event.type === LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED
    ) {
      owner ??= event.data.userId;
    } else if (event.type === LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED) {
      isShared = event.data.isShared ?? isShared;
    } else if (event.type === LANGY_CONVERSATION_EVENT_TYPES.ARCHIVED) {
      return false;
    }
  }
  return owner === userId || isShared;
}

/**
 * Reading a conversation back: one by id, the event tail after a cursor, the local-control
 * record, and the sidebar's list and page. Every read tolerates the dispatch window, where an
 * admitted send has a turn receipt before its projection row lands.
 */
type LangyConversationReadOptions = {
  repository: LangyConversationRepository;
  events: LangyConversationEventsReader | null;
  turnStates: StateProjectionStore<LangyConversationTurnData> | null;
  runtime: Pick<LangyConversationRuntime, "now">;
  /** Asked live whenever a team row could be in play (ADR-232); absent, no team row exists. */
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
};

export class LangyConversationReadService {
  static create(deps: LangyConversationReadOptions): LangyConversationReadService {
    return new LangyConversationReadService(deps);
  }

  private readonly teamView: LangyConversationTeamViewService;
  private readonly listRows: LangyConversationListRowsService;

  private constructor(private readonly deps: LangyConversationReadOptions) {
    this.listRows = LangyConversationListRowsService.create({ repository: deps.repository });
    this.teamView = LangyConversationTeamViewService.create({
      repository: deps.repository,
      teamGate: deps.teamGate,
    });
  }

  /**
   * Visibility read tolerant of the async fold. Evidence that the caller will see the
   * row extends the wait to the full budget; every other miss exits at one shared
   * grace (no existence oracle). The answer always comes from the retried read.
   */
  private async findVisibleToleratingDispatchLag({
    id,
    projectId,
    userId,
    team = this.teamView.teamOnce({ projectId, userId }),
  }: {
    id: string;
    projectId: string;
    userId: string;
    team?: AskTeam;
  }): Promise<ShownRow | null> {
    let waitOutFullBudget = false;
    for (let attempt = 0; attempt <= DISPATCH_LAG_ATTEMPTS; attempt++) {
      const shown = await this.teamView.findShown({ id, projectId, userId, team });
      if (shown) {
        return shown;
      }

      // Re-asked every beat until it says wait: the receipt lands on the same
      // send we are waiting for, so "no evidence yet" early on means "too soon
      // to tell". The log is consulted once, at the grace exit, for every id.
      waitOutFullBudget =
        waitOutFullBudget ||
        (await this.dispatchInFlightEvidence({
          id,
          projectId,
          userId,
          consultLog: attempt === DISPATCH_EVIDENCE_GRACE_ATTEMPTS,
        }));
      if (!waitOutFullBudget && attempt >= DISPATCH_EVIDENCE_GRACE_ATTEMPTS) {
        return null;
      }

      if (attempt === DISPATCH_LAG_ATTEMPTS) {
        return null;
      }

      await new Promise((resolve) => setTimeout(resolve, DISPATCH_LAG_RETRY_MS));
    }

    return null;
  }

  /** The release flag, then membership only where team Langy is released (ADR-232). */
  askTeam({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    return this.teamView.askTeam({ projectId, userId });
  }

  /**
   * Whether a projection miss is worth waiting out. The sender's indexed admission
   * receipt decides; the event log only adds the case it cannot see, a non-owner
   * reading a just-shared conversation. No reader or a failed read keeps the receipt's answer.
   */
  private async dispatchInFlightEvidence({
    id,
    projectId,
    userId,
    consultLog,
  }: {
    id: string;
    projectId: string;
    userId: string;
    consultLog: boolean;
  }): Promise<boolean> {
    const admitted = await this.deps.repository
      .hasAdmittedTurn({ projectId, conversationId: id, userId })
      .catch(() => false);
    if (admitted || !consultLog || !this.deps.events) return admitted;
    try {
      const events = await this.deps.events.getEventsOccurredSince({
        aggregateId: id,
        context: { tenantId: createTenantId(projectId) },
        aggregateType: "langy_conversation",
        occurredAtFromMs: Math.max(0, this.deps.runtime.now() - DISPATCH_EVIDENCE_WINDOW_MS),
      });
      return events.length > 0 && eventLogSaysVisible(events, userId);
    } catch (error) {
      conversationServiceLogger.warn(
        {
          projectId,
          conversationId: id,
          error: error instanceof Error ? error.message : String(error),
        },
        "Event-log evidence read failed during the dispatch window — keeping the admission receipt's answer",
      );
      return admitted;
    }
  }

  /**
   * A conversation the caller may open, a closed team one excluded; THROWS not-found rather than
   * returning null, since the old null conflated "doesn't exist", "not visible" and "projection
   * not written yet" — the last one hid a real bug.
   */
  async getById({
    id,
    projectId,
    userId,
    team,
  }: {
    id: string;
    projectId: string;
    userId: string;
    /** The turn's one team answer, when it already holds one (ADR-232); absent, asked here. */
    team?: AskTeam;
  }): Promise<ConversationDetail> {
    const detail = await this.findShownById({ id, projectId, userId, team });
    if (detail?.access !== LANGY_CONVERSATION_ACCESS.OPEN) {
      throw new LangyConversationNotFoundError(id);
    }

    return detail;
  }

  /**
   * The conversation as the reader's list shows it: open, or closed with its title only
   * (ADR-232 decision 7). Null when they cannot see it. Content reads go through `getById`.
   */
  async findShownById({
    id,
    projectId,
    userId,
    team,
  }: {
    id: string;
    projectId: string;
    userId: string;
    team?: AskTeam;
  }): Promise<ConversationDetail | null> {
    const shown = await this.findVisibleToleratingDispatchLag({ id, projectId, userId, team });
    return shown ? toDetail({ ...shown, userId }) : null;
  }

  /** Throws `LangyConversationNotFoundError` unless the reader may open the conversation. */
  async assertReadable({
    id,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<void> {
    const shown = await this.findVisibleToleratingDispatchLag({ id, projectId, userId });
    if (shown?.access !== LANGY_CONVERSATION_ACCESS.OPEN) {
      throw new LangyConversationNotFoundError(id);
    }
  }

  /**
   * The conversation's durable TURN events after a cursor (ADR-059 §2/§3),
   * authorized like `getById`, restricted to the TURN vocabulary so no
   * server-only spine field (`runToken`, handoff tokens) ever reaches the wire.
   */
  async getEventsAfter({
    projectId,
    conversationId,
    userId,
    after,
  }: {
    projectId: string;
    conversationId: string;
    userId: string;
    after: LangyEventCursor;
  }): Promise<{
    events: LangyConversationTurnWireEvent[];
    /** Position of the last returned event; `after` when the tail is empty. */
    cursor: LangyEventCursor;
    /** True when the tail was cut at the ceiling — fetch again from `cursor`. */
    truncated: boolean;
  }> {
    await this.assertReadable({ id: conversationId, projectId, userId });

    // No event store configured (event sourcing disabled) means there are no
    // durable events at all — an empty tail is the honest answer.
    if (!this.deps.events) {
      return { events: [], cursor: after, truncated: false };
    }

    const all = await this.deps.events.getEventsOccurredSince({
      aggregateId: conversationId,
      context: { tenantId: createTenantId(projectId) },
      aggregateType: "langy_conversation",
      occurredAtFromMs: Math.max(0, after.acceptedAt - REHYDRATION_WINDOW_MS),
    });

    const turnTypes: readonly string[] = LANGY_CONVERSATION_TURN_EVENT_TYPES;
    const tail = all.filter(
      (event) => turnTypes.includes(event.type) && !cursorHasReachedEvent(after, event),
    );

    const truncated = tail.length > CONVERSATION_EVENT_TAIL_LIMIT;
    if (truncated) {
      conversationServiceLogger.warn(
        { projectId, conversationId, tailLength: tail.length },
        "Langy event tail exceeded the response ceiling — serving a truncated page",
      );
    }

    const page = truncated ? tail.slice(0, CONVERSATION_EVENT_TAIL_LIMIT) : tail;

    const events = page.map((event) =>
      langyConversationTurnEventSchema.parse({
        id: event.id,
        createdAt: event.createdAt,
        occurredAt: event.occurredAt,
        type: event.type,
        data: event.data,
      }),
    );

    const last = events.at(-1);

    return {
      events,
      cursor: last ? { acceptedAt: last.createdAt, eventId: last.id } : after,
      truncated,
    };
  }

  /** One turn's projected state, authorized like `getById`; empty until its first event folds. */
  async findTurn({
    projectId,
    conversationId,
    turnId,
    userId,
  }: {
    projectId: string;
    conversationId: string;
    turnId: string;
    userId: string;
  }): Promise<LangyConversationTurnData[]> {
    await this.assertReadable({ id: conversationId, projectId, userId });
    if (!this.deps.turnStates) {
      return [];
    }

    const read = await this.deps.turnStates.get(makeConversationTurnKey(conversationId, turnId), {
      tenantId: createTenantId(projectId),
      aggregateId: conversationId,
    });
    return read.kind === "folded" ? [read.projection.state] : [];
  }

  /**
   * The developer's own machine in one conversation, off the durable record
   * (ADR-129): every card it raised in order, and whether it's connected now.
   * The live stream can't answer either for an adopted tab.
   */
  async getLocalRecord({
    projectId,
    conversationId,
    userId,
  }: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<LangyLocalRecord> {
    await this.assertReadable({ id: conversationId, projectId, userId });

    if (!this.deps.events) {
      return { waits: [], workspaceConnected: false };
    }

    const all = await this.deps.events.getEventsOccurredSince({
      aggregateId: conversationId,
      context: { tenantId: createTenantId(projectId) },
      aggregateType: "langy_conversation",
      occurredAtFromMs: 0,
    });

    return {
      waits: recordWaitsOf(foldWaitTurns(all)),
      workspaceConnected: lastWorkspaceConnection(all),
    };
  }

  /**
   * The latest request to share a folder this conversation recorded, and whether a folder
   * connected through it (ADR-129). The open request lives in Redis only while a terminal can
   * approve it; this says why there is nothing to approve. The caller proves the conversation.
   */
  async getLatestLocalControlRequest({
    projectId,
    conversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<LatestControlRequestReading> {
    if (!this.deps.events) return { kind: "no_request_recorded" };
    const all = await this.deps.events.getEventsOccurredSince({
      aggregateId: conversationId,
      context: { tenantId: createTenantId(projectId) },
      aggregateType: "langy_conversation",
      occurredAtFromMs: 0,
    });
    return pickLatestControlRequest(all);
  }

  /**
   * `getById`, but absence is an answer, not an error — for callers that
   * genuinely tolerate "no fold yet" (the chat route's busy-guard). Every
   * other caller should use `getById` and let the domain error travel.
   */
  async findByIdVisible({
    id,
    projectId,
    userId,
    team,
  }: {
    id: string;
    projectId: string;
    userId: string;
    /** The turn's one team answer, when it already holds one (ADR-232); absent, asked here. */
    team?: AskTeam;
  }): Promise<ConversationDetail | null> {
    try {
      return await this.getById({ id, projectId, userId, team });
    } catch (error) {
      if (LangyConversationNotFoundError.is(error)) {
        return null;
      }

      throw error;
    }
  }

  async getAll({
    projectId,
    userId,
    limit = 50,
  }: {
    projectId: string;
    userId: string;
    limit?: number;
  }): Promise<ConversationListItem[]> {
    const team = await this.teamView.listTeam({ projectId, userId });
    const rows = await this.listRows.find({ projectId, userId, team, take: limit });

    return this.teamView.listItemsOf({ rows, userId, team });
  }

  /** The project's most recently active team conversations. The caller has already decided the
   * reader is on the team (the panel's roster), so the team is not asked a second time here. */
  async findRecentTeamConversationIds({
    projectId,
    limit,
  }: {
    projectId: string;
    limit: number;
  }): Promise<string[]> {
    return this.deps.repository.findRecentTeamConversationIds({ projectId, limit });
  }

  /**
   * Keyset-paginated recent conversations. The repository receives one
   * look-ahead row so this layer can expose an opaque next cursor without a
   * separate count query.
   */
  async getPage({
    projectId,
    userId,
    limit = 30,
    cursor,
    query,
  }: {
    projectId: string;
    userId: string;
    limit?: number;
    cursor?: LangyConversationListCursor;
    query?: string;
  }): Promise<ConversationListPage> {
    const normalizedQuery = query?.trim() || undefined;
    const team = await this.teamView.listTeam({ projectId, userId });
    const rows = await this.listRows.find({
      projectId,
      userId,
      team,
      take: limit + 1,
      ...(cursor ? { cursor } : {}),
      ...(normalizedQuery ? { query: normalizedQuery } : {}),
    });
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows.at(-1);

    return {
      items: this.teamView.listItemsOf({ rows: pageRows, userId, team }),
      nextCursor:
        hasMore && last ? { lastActivityAtMs: deriveLangyListOrderAt(last), id: last.id } : null,
    };
  }
}
