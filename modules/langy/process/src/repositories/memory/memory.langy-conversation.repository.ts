import type { StoredProjection } from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LangyConversationNotFoundError,
  type LangyConversationStateData,
  type LangyUsageCount,
} from "@langwatch/langy-contract";

import {
  type LangyConversationOwnership,
  langyConversationOwnershipOf,
  langyConversationVisibilityOf,
} from "../../rules/langy-conversation-scope.rules.ts";
import type { LangyTurnFactRow, LangyTurnOutcomeRow } from "../../rules/langy-turn-facts.rules.ts";
import {
  LangyConversationRepository,
  type LangyConversationCreatedBefore,
  type LangyConversationListCursor,
  type LangyConversationListTeamRows,
  type LangyConversationResumeState,
  type LangyConversationRow,
} from "../langy-conversation-projection.repository.ts";
import type { LangyMemoryStore } from "./langy-memory.store.ts";

type Projection = StoredProjection<LangyConversationStateData>;

function toRow(projection: Projection): LangyConversationRow {
  const { state } = projection;
  return {
    id: state.ConversationId,
    userId: state.UserId,
    title: state.Title,
    isShared: state.IsShared,
    origin: state.Origin,
    visibility: langyConversationVisibilityOf(state.Visibility),
    status: state.Status,
    currentTurnId: state.CurrentTurnId,
    lastError: state.LastError,
    lastModel: state.LastModel,
    messageCount: state.MessageCount,
    lastActivityAtMs: state.LastActivityAt ?? 0,
    cursorActivityAtMs: state.LastActivityAt,
    createdAtMs: projection.createdAt,
    eventCursor: { acceptedAt: projection.cursor.acceptedAt, eventId: projection.cursor.eventId },
  };
}

/** Own, shared, and team conversations only when the caller asked membership and got a yes. */
function isVisibleTo({
  projection,
  userId,
  includeTeam,
}: {
  projection: Projection;
  userId: string;
  includeTeam: boolean;
}): boolean {
  const { state } = projection;
  return (
    state.UserId === userId ||
    state.IsShared ||
    (includeTeam && state.Visibility === LANGY_CONVERSATION_VISIBILITY.TEAM)
  );
}

function isTeam(projection: Projection): boolean {
  return (
    langyConversationVisibilityOf(projection.state.Visibility) ===
    LANGY_CONVERSATION_VISIBILITY.TEAM
  );
}

/** Which rows a list read holds, as `findAllForUser` takes it. */
function isListedTo({
  projection,
  userId,
  teamRows,
}: {
  projection: Projection;
  userId: string;
  teamRows: LangyConversationListTeamRows | undefined;
}): boolean {
  if (teamRows === "none" && isTeam(projection)) return false;
  return isVisibleTo({ projection, userId, includeTeam: teamRows === "all" });
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Activity descending with null last, then id descending: the live list's order. */
function byRecentActivity(a: Projection, b: Projection): number {
  const left = a.state.LastActivityAt;
  const right = b.state.LastActivityAt;
  if (left !== right) {
    if (left === null) return 1;
    if (right === null) return -1;
    return right - left;
  }
  return compareIds(b.state.ConversationId, a.state.ConversationId);
}

/** Creation time descending, then id descending: a former member's closed rows' order. */
function byCreation(a: Projection, b: Projection): number {
  return b.createdAt - a.createdAt || compareIds(b.state.ConversationId, a.state.ConversationId);
}

function isCreatedBefore(projection: Projection, before: LangyConversationCreatedBefore): boolean {
  if (projection.createdAt !== before.createdAtMs) return projection.createdAt < before.createdAtMs;
  return before.id === null || projection.state.ConversationId < before.id;
}

function isAfter(projection: Projection, cursor: LangyConversationListCursor): boolean {
  const activity = projection.state.LastActivityAt;
  const id = projection.state.ConversationId;
  if (cursor.lastActivityAtMs === null) return activity === null && id < cursor.id;
  if (activity === null) return true;
  return (
    activity < cursor.lastActivityAtMs || (activity === cursor.lastActivityAtMs && id < cursor.id)
  );
}

/** The memory twin of `PrismaLangyConversationRepository`, over the rows the folds stored. */
export class MemoryLangyConversationRepository extends LangyConversationRepository {
  static create(store: LangyMemoryStore): MemoryLangyConversationRepository {
    return new MemoryLangyConversationRepository(store);
  }

  private constructor(private readonly store: LangyMemoryStore) {
    super();
  }

  async countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<LangyUsageCount> {
    const projects = new Set(input.projectIds);
    const since = input.since;
    const turns = [...this.store.turns.values()].filter((row) => projects.has(row.projectId));
    const owners = new Set(
      [...this.store.conversations.values()]
        .filter((row) => projects.has(row.projectId))
        .filter(
          (row) =>
            since === undefined ||
            (row.projection.state.LastActivityAt ?? -Infinity) >= since ||
            row.projection.createdAt >= since,
        )
        .map((row) => row.projection.state.UserId),
    );
    const first = turns
      .map((row) => row.projection.createdAt)
      .reduce<number | undefined>(
        (min, at) => (min === undefined || at < min ? at : min),
        undefined,
      );
    return {
      turns: turns.filter((row) => since === undefined || row.projection.createdAt >= since).length,
      activeUsers: owners.size,
      ...(first !== undefined ? { firstTurnAt: first } : {}),
    };
  }

  async findTurnOutcomeRows(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
    limit: number;
  }): Promise<{ rows: LangyTurnOutcomeRow[]; truncated: boolean }> {
    const projects = new Set(input.projectIds);
    const found = this.turnFactRows()
      .filter(
        (row) =>
          projects.has(row.projectId) &&
          row.createdAt >= input.since &&
          row.createdAt < input.until,
      )
      .toSorted((a, b) => a.createdAt - b.createdAt || compareIds(a.turnId, b.turnId));
    return {
      rows: found.slice(0, input.limit).map((row) => ({
        status: row.status,
        error: row.error,
        createdAt: row.createdAt,
        userId: row.userId,
        model: row.model,
        failedToolCalls: row.toolCalls
          .filter((call) => call.status === "failed")
          .map((call) =>
            call.command === undefined
              ? { toolName: call.toolName }
              : { toolName: call.toolName, command: call.command },
          ),
      })),
      truncated: found.length > input.limit,
    };
  }

  async findConversationTurnFactRows(input: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyTurnFactRow[]> {
    return this.turnFactRows()
      .filter(
        (row) => row.projectId === input.projectId && row.conversationId === input.conversationId,
      )
      .toSorted((a, b) => a.createdAt - b.createdAt || compareIds(a.turnId, b.turnId));
  }

  async conversationExists(input: { projectId: string; conversationId: string }): Promise<boolean> {
    return this.store.conversations.has(`${input.projectId}:${input.conversationId}`);
  }

  private turnFactRows(): LangyTurnFactRow[] {
    return [...this.store.turns.values()].map(({ projectId, projection }) => {
      const { state } = projection;
      const owner = this.find(projectId, state.ConversationId)?.state;
      return {
        projectId,
        conversationId: state.ConversationId,
        turnId: state.TurnId,
        status: state.Status,
        error: state.Error,
        createdAt: projection.createdAt,
        startedAt: state.StartedAt,
        endedAt: state.EndedAt,
        userId: owner?.UserId ?? null,
        model: owner?.LastModel ?? null,
        toolCalls: state.ToolCalls,
      };
    });
  }

  async getVisibleById(params: {
    id: string;
    projectId: string;
    userId: string;
    includeTeam?: boolean;
  }): Promise<LangyConversationRow> {
    const projection = this.find(params.projectId, params.id);
    if (
      !projection ||
      projection.state.ArchivedAt !== null ||
      !isVisibleTo({
        projection,
        userId: params.userId,
        includeTeam: params.includeTeam ?? false,
      })
    ) {
      throw new LangyConversationNotFoundError(params.id);
    }
    return toRow(projection);
  }

  async findOwnership(params: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<LangyConversationOwnership> {
    const projection = this.find(params.projectId, params.id);
    const row = projection
      ? {
          ownerUserId: projection.state.UserId,
          archived: projection.state.ArchivedAt !== null,
          visibility: projection.state.Visibility,
        }
      : null;
    return langyConversationOwnershipOf({ row, userId: params.userId });
  }

  async findAllForUser(params: {
    projectId: string;
    userId: string;
    teamRows?: LangyConversationListTeamRows;
    limit: number;
    cursor?: LangyConversationListCursor;
    query?: string;
  }): Promise<LangyConversationRow[]> {
    const cursor = params.cursor;
    return this.titledInProject(params)
      .filter((projection) =>
        isListedTo({ projection, userId: params.userId, teamRows: params.teamRows }),
      )
      .filter((projection) => !cursor || isAfter(projection, cursor))
      .toSorted(byRecentActivity)
      .slice(0, params.limit)
      .map(toRow);
  }

  async findVisibleTeamRowsByCreation(params: {
    projectId: string;
    userId: string;
    limit: number;
    before?: LangyConversationCreatedBefore;
    query?: string;
  }): Promise<LangyConversationRow[]> {
    const before = params.before;
    return this.titledInProject(params)
      .filter((projection) => isTeam(projection) && projection.state.UserId === params.userId)
      .filter((projection) => !before || isCreatedBefore(projection, before))
      .toSorted(byCreation)
      .slice(0, params.limit)
      .map((projection) => ({ ...toRow(projection), cursorActivityAtMs: projection.createdAt }));
  }

  async findRecentTeamConversationIds(params: {
    projectId: string;
    limit: number;
  }): Promise<string[]> {
    return this.titledInProject(params)
      .filter((projection) => isTeam(projection))
      .toSorted(byRecentActivity)
      .slice(0, params.limit)
      .map((projection) => projection.state.ConversationId);
  }

  async findRunConversationIds(params: {
    projectId: string;
    sinceMs: number;
    limit: number;
  }): Promise<string[]> {
    return this.inProject(params.projectId)
      .filter(
        (projection) =>
          projection.state.Origin === LANGY_CONVERSATION_ORIGIN.RUN &&
          projection.createdAt >= params.sinceMs,
      )
      .toSorted(byCreation)
      .slice(0, params.limit)
      .map((projection) => projection.state.ConversationId);
  }

  async findActiveOwnedIds(params: { projectId: string; userId: string }): Promise<string[]> {
    return this.inProject(params.projectId)
      .filter(
        (projection) =>
          projection.state.UserId === params.userId &&
          projection.state.ArchivedAt === null &&
          projection.state.Visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM,
      )
      .map((projection) => projection.state.ConversationId);
  }

  async getResumeState(params: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyConversationResumeState> {
    const projection = this.find(params.projectId, params.conversationId);
    if (!projection || projection.state.ArchivedAt !== null) {
      throw new LangyConversationNotFoundError(params.conversationId);
    }
    const { PendingHandoffToken, PendingHandoffTurnId, RunToken } = projection.state;
    return {
      pendingHandoff:
        PendingHandoffToken && PendingHandoffTurnId
          ? { token: PendingHandoffToken, turnId: PendingHandoffTurnId }
          : null,
      runToken: RunToken,
    };
  }

  async findCurrentTurnId(params: {
    projectId: string;
    conversationId: string;
  }): Promise<string | null> {
    const state = this.find(params.projectId, params.conversationId)?.state;
    return state && state.ArchivedAt === null ? state.CurrentTurnId : null;
  }

  async hasAdmittedTurn(params: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<boolean> {
    return [...this.store.turnRequests.values()].some(
      (receipt) =>
        receipt.projectId === params.projectId &&
        receipt.conversationId === params.conversationId &&
        receipt.userId === params.userId,
    );
  }

  async turnExists(params: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<boolean> {
    return this.store.turns.has(`${params.projectId}:${params.conversationId}:${params.turnId}`);
  }

  private find(projectId: string, conversationId: string): Projection | undefined {
    return this.store.conversations.get(`${projectId}:${conversationId}`)?.projection;
  }

  /** The project's unarchived rows whose title holds the search, when there is one. */
  private titledInProject(params: { projectId: string; query?: string }): Projection[] {
    const query = params.query?.toLowerCase();
    return this.inProject(params.projectId)
      .filter((projection) => projection.state.ArchivedAt === null)
      .filter(
        (projection) => !query || (projection.state.Title ?? "").toLowerCase().includes(query),
      );
  }

  private inProject(projectId: string): Projection[] {
    return [...this.store.conversations.values()]
      .filter((row) => row.projectId === projectId)
      .map((row) => row.projection);
  }
}
