import {
  createTenantId,
  REHYDRATION_WINDOW_MS,
  type StateProjectionStore,
} from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import {
  cursorHasReachedEvent,
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_TURN_EVENT_TYPES,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationAccess,
  type LangyConversationTurnData,
  makeConversationTurnKey,
  type LangyConversationTurnWireEvent,
  type LangyEventCursor,
  type LangyLocalRecord,
  langyConversationTurnEventSchema,
  LangyConversationNotFoundError,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import type {
  LangyConversationListCursor,
  LangyConversationRepository,
  LangyConversationRow,
} from "../../../repositories/langy-conversation-projection.repository.ts";
import { langyConversationAccessOf } from "../../../rules/langy-conversation-scope.rules.ts";
import {
  foldWaitTurns,
  lastWorkspaceConnection,
  recordWaitsOf,
  toDetail,
  toListItem,
  type ConversationDetail,
  type ConversationListItem,
  type ConversationListPage,
} from "../../../rules/langy-conversation-shape.rules.ts";
import {
  pickLatestControlRequest,
  type LatestControlRequestReading,
} from "../../../rules/langy-local-control-request-state.rules.ts";
import {
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
  type LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import type { LangyConversationEventsReader } from "./langy-conversation.service.ts";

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
 * How many attempts may pass with no admitted-turn receipt before concluding
 * the id is unknown. Cannot be zero: the receipt is written by the send
 * itself, so an immediate read can find no evidence and wrongly return not-found.
 */
const DISPATCH_HANDOFF_GRACE_ATTEMPTS = 3;

const conversationServiceLogger = createLogger("langwatch:langy:conversation-service");

/**
 * Reading a conversation back: one by id, the event tail after a cursor, the local-control
 * record, and the sidebar's list and page. Every read tolerates the dispatch window, where an
 * admitted send has a turn receipt before its projection row lands.
 */
type LangyConversationReadOptions = {
  repository: LangyConversationRepository;
  events: LangyConversationEventsReader | null;
  turnStates: StateProjectionStore<LangyConversationTurnData> | null;
  /** Asked live whenever a team row could be in play (ADR-232); absent, no team row exists. */
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
};

/** A conversation the reader can see, and whether they may open it. */
type ShownRow = { row: LangyConversationRow; access: LangyConversationAccess };

/** One read's team answer, asked at most once and only if the read needs it. */
type AskTeam = () => Promise<LangyTeamReadAnswer>;

export class LangyConversationReadService {
  static create(deps: LangyConversationReadOptions): LangyConversationReadService {
    return new LangyConversationReadService(deps);
  }

  private constructor(private readonly deps: LangyConversationReadOptions) {}

  /**
   * The visibility read, tolerant of the DISPATCH window: a just-admitted
   * send has a turn receipt before its projection row lands, so "missing row
   * + receipt" means NOT YET, retried briefly rather than reported as absent.
   */
  private async findVisibleToleratingDispatchLag({
    id,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ShownRow | null> {
    const team = this.teamOnce({ projectId, userId });
    for (let attempt = 0; attempt <= DISPATCH_LAG_ATTEMPTS; attempt++) {
      const shown = await this.findShown({ id, projectId, userId, team });
      if (shown) {
        return shown;
      }

      // Re-asked every beat, not once up front: the receipt lands on the same
      // send we are waiting for, so "no receipt yet" early on means "too soon
      // to tell", not "no such conversation".
      const admitted = await this.deps.repository
        .hasAdmittedTurn({ projectId, conversationId: id, userId })
        .catch(() => false);
      if (!admitted && attempt >= DISPATCH_HANDOFF_GRACE_ATTEMPTS) {
        return null;
      }

      if (attempt === DISPATCH_LAG_ATTEMPTS) {
        return null;
      }

      await new Promise((resolve) => setTimeout(resolve, DISPATCH_LAG_RETRY_MS));
    }

    return null;
  }

  /**
   * One read of the row the reader can see. The team is asked only when it decides the answer:
   * the row is a team one, or the reader's own and shared rows hold none with this id.
   */
  private async findShown({
    id,
    projectId,
    userId,
    team,
  }: {
    id: string;
    projectId: string;
    userId: string;
    team: AskTeam;
  }): Promise<ShownRow | null> {
    const row =
      (await this.findVisibleRow({ id, projectId, userId, includeTeam: false })) ??
      ((await team()) === LANGY_TEAM_READ.MEMBER
        ? await this.findVisibleRow({ id, projectId, userId, includeTeam: true })
        : null);
    if (!row) return null;
    if (row.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM) {
      return { row, access: LANGY_CONVERSATION_ACCESS.OPEN };
    }

    const answer = await team();
    if (answer === LANGY_TEAM_READ.NO_TEAM) return null;
    return {
      row,
      access: langyConversationAccessOf({
        visibility: row.visibility,
        isTeamMember: answer === LANGY_TEAM_READ.MEMBER,
      }),
    };
  }

  private findVisibleRow(input: {
    id: string;
    projectId: string;
    userId: string;
    includeTeam: boolean;
  }): Promise<LangyConversationRow | null> {
    const { includeTeam, ...visibleTo } = input;
    return this.deps.repository
      .getVisibleById({ ...visibleTo, ...(includeTeam ? { includeTeam } : {}) })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "langy_conversation_not_found") {
          return null;
        }
        throw error;
      });
  }

  /** A memoised live team ask, so one read never asks twice. */
  private teamOnce({ projectId, userId }: { projectId: string; userId: string }): AskTeam {
    let asked: Promise<LangyTeamReadAnswer> | null = null;
    return () => (asked ??= this.askTeam({ projectId, userId }));
  }

  /** The release flag, then membership only where team Langy is released (ADR-232). */
  private askTeam({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    if (!this.deps.teamGate) return Promise.resolve(LANGY_TEAM_READ.NO_TEAM);
    return this.deps.teamGate.ask({ projectId, userId });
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
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ConversationDetail> {
    const detail = await this.findShownById({ id, projectId, userId });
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
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ConversationDetail | null> {
    const shown = await this.findVisibleToleratingDispatchLag({ id, projectId, userId });
    return shown ? toDetail({ ...shown, userId }) : null;
  }

  /**
   * Whether the reader sees this conversation only as closed, read once without waiting out the
   * dispatch window: a write path asks it of a conversation it already found.
   */
  async isClosedFor({
    id,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<boolean> {
    const shown = await this.findShown({
      id,
      projectId,
      userId,
      team: this.teamOnce({ projectId, userId }),
    });
    return shown?.access === LANGY_CONVERSATION_ACCESS.CLOSED;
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
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ConversationDetail | null> {
    try {
      return await this.getById({ id, projectId, userId });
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
    const team = await this.askTeam({ projectId, userId });
    const rows = await this.deps.repository.findAllForUser({
      projectId,
      userId,
      ...(team === LANGY_TEAM_READ.MEMBER ? { includeTeam: true } : {}),
      limit,
    });

    return this.listItemsOf({ rows, userId, team });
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
    const team = await this.askTeam({ projectId, userId });
    const rows = await this.deps.repository.findAllForUser({
      projectId,
      userId,
      ...(team === LANGY_TEAM_READ.MEMBER ? { includeTeam: true } : {}),
      limit: limit + 1,
      ...(cursor ? { cursor } : {}),
      ...(normalizedQuery ? { query: normalizedQuery } : {}),
    });
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows.at(-1);
    const rawCursorActivity =
      last?.cursorActivityAtMs === undefined
        ? (last?.lastActivityAtMs ?? null)
        : last.cursorActivityAtMs;

    return {
      // The cursor follows the rows read, so a row left out never cuts the next page short.
      items: this.listItemsOf({ rows: pageRows, userId, team }),
      nextCursor: hasMore && last ? { lastActivityAtMs: rawCursorActivity, id: last.id } : null,
    };
  }

  /**
   * Listed rows: the reader's own team conversation lists as closed once they leave the team, one
   * they did not start was left out by the query, and none is listed where there is no team.
   */
  private listItemsOf({
    rows,
    userId,
    team,
  }: {
    rows: LangyConversationRow[];
    userId: string;
    team: LangyTeamReadAnswer;
  }): ConversationListItem[] {
    return rows
      .filter(
        (row) =>
          team !== LANGY_TEAM_READ.NO_TEAM || row.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM,
      )
      .map((row) =>
        toListItem({
          row,
          userId,
          access: langyConversationAccessOf({
            visibility: row.visibility,
            isTeamMember: team === LANGY_TEAM_READ.MEMBER,
          }),
        }),
      );
  }
}
