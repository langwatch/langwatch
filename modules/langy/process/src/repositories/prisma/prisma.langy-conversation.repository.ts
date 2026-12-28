import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LangyConversationNotFoundError,
  langyTurnToolCallSchema,
  type LangyUsageCount,
} from "@langwatch/langy-contract";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import {
  type LangyConversationOwnership,
  langyConversationOwnershipOf,
  langyConversationVisibilityOf,
} from "../../rules/langy-conversation-scope.rules.ts";
import type { LangyTurnFactRow, LangyTurnOutcomeRow } from "../../rules/langy-turn-facts.rules.ts";
import { LangyConversationRepository } from "../langy-conversation-projection.repository.ts";
import type {
  LangyConversationCreatedBefore,
  LangyConversationListCursor,
  LangyConversationListTeamRows,
  LangyConversationResumeState,
  LangyConversationRow,
} from "../langy-conversation-projection.repository.ts";
import type { LangyDatabase } from "./langy-database.mapper.ts";

type Row = Prisma.LangyConversationProjectionGetPayload<object>;

const toolCallsSchema = z.array(langyTurnToolCallSchema);
const failedToolCallsSchema = z.array(
  z.object({ toolName: z.string(), command: z.string().optional() }),
);

type TurnOutcomeSqlRow = {
  status: string;
  error: string | null;
  createdAt: number;
  userId: string | null;
  lastModel: string | null;
  failedToolCalls: unknown;
};
const TURN_FACT_COLUMNS = {
  projectId: true,
  ConversationId: true,
  TurnId: true,
  Status: true,
  Error: true,
  CreatedAt: true,
  StartedAt: true,
  EndedAt: true,
  ToolCalls: true,
} as const;
type TurnFactColumns = Prisma.LangyConversationTurnProjectionGetPayload<{
  select: typeof TURN_FACT_COLUMNS;
}>;

function toRow(row: Row): LangyConversationRow {
  return {
    id: row.ConversationId,
    userId: row.UserId,
    title: row.Title,
    isShared: row.IsShared,
    origin: row.Origin,
    visibility: langyConversationVisibilityOf(row.Visibility),
    status: row.Status,
    currentTurnId: row.CurrentTurnId,
    lastError: row.LastError,
    lastModel: row.LastModel,
    messageCount: row.MessageCount,
    lastActivityAtMs: row.LastActivityAt ?? 0,
    cursorActivityAtMs: row.LastActivityAt,
    createdAtMs: row.CreatedAt,
    eventCursor: { acceptedAt: row.AcceptedAt, eventId: row.LastEventId },
  };
}

/** Own, shared, and team conversations only when the caller asked membership and got a yes. */
function visibleTo({
  userId,
  includeTeam,
}: {
  userId: string;
  includeTeam: boolean;
}): Prisma.LangyConversationProjectionWhereInput[] {
  return [
    { UserId: userId },
    { IsShared: true },
    ...(includeTeam ? [{ Visibility: LANGY_CONVERSATION_VISIBILITY.TEAM }] : []),
  ];
}

/** A stored visibility other than `team`, a missing one included, reads as private. */
const NOT_TEAM: Prisma.LangyConversationProjectionWhereInput = {
  OR: [{ Visibility: null }, { Visibility: { not: LANGY_CONVERSATION_VISIBILITY.TEAM } }],
};

function createdBefore({
  createdAtMs,
  id,
}: LangyConversationCreatedBefore): Prisma.LangyConversationProjectionWhereInput {
  return {
    OR: [
      { CreatedAt: { lt: createdAtMs } },
      id === null
        ? { CreatedAt: createdAtMs }
        : { CreatedAt: createdAtMs, ConversationId: { lt: id } },
    ],
  };
}

function afterCursor(
  cursor: LangyConversationListCursor,
): Prisma.LangyConversationProjectionWhereInput {
  if (cursor.lastActivityAtMs === null) {
    return {
      LastActivityAt: null,
      ConversationId: { lt: cursor.id },
    };
  }

  return {
    OR: [
      { LastActivityAt: { lt: cursor.lastActivityAtMs } },
      {
        LastActivityAt: cursor.lastActivityAtMs,
        ConversationId: { lt: cursor.id },
      },
      // Null activity sorts after every concrete activity timestamp.
      { LastActivityAt: null },
    ],
  };
}

export class PrismaLangyConversationRepository extends LangyConversationRepository {
  constructor(private readonly prisma: LangyDatabase) {
    super();
  }

  static create(database: LangyDatabase): PrismaLangyConversationRepository {
    return new PrismaLangyConversationRepository(database);
  }

  /** Turns by the day they were taken; people as distinct owners active in the window. */
  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<LangyUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [turns, owners, first] = await Promise.all([
      this.prisma.langyConversationTurnProjection.count({
        where: since === undefined ? scope : { ...scope, CreatedAt: { gte: since } },
      }),
      this.prisma.langyConversationProjection.groupBy({
        by: ["UserId"],
        where:
          since === undefined
            ? scope
            : {
                ...scope,
                // Active when its last activity falls in the window, or it opened there unstamped.
                OR: [{ LastActivityAt: { gte: since } }, { CreatedAt: { gte: since } }],
              },
      }),
      this.prisma.langyConversationTurnProjection.findFirst({
        where: scope,
        orderBy: { CreatedAt: "asc" },
        select: { CreatedAt: true },
      }),
    ]);
    return {
      turns,
      activeUsers: owners.length,
      ...(first ? { firstTurnAt: Number(first.CreatedAt) } : {}),
    };
  }

  /** One statement: the owner join and the failed-call cut run in Postgres, not the call bodies. */
  async findTurnOutcomeRows({
    projectIds,
    since,
    until,
    limit,
  }: {
    projectIds: readonly string[];
    since: number;
    until: number;
    limit: number;
  }): Promise<{ rows: LangyTurnOutcomeRow[]; truncated: boolean }> {
    const found = await this.prisma.$queryRaw<TurnOutcomeSqlRow[]>`
      SELECT t."status", t."error", t."createdAt", c."userId", c."lastModel",
        COALESCE((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'toolName', call->'toolName', 'command', call->'command')))
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(t."toolCalls") = 'array' THEN t."toolCalls" ELSE '[]'::jsonb END
          ) AS call
          WHERE call->>'status' = 'failed'
        ), '[]'::jsonb) AS "failedToolCalls"
      FROM "LangyConversationTurnProjection" t
      LEFT JOIN "LangyConversationProjection" c
        ON c."projectId" = t."projectId" AND c."conversationId" = t."conversationId"
      WHERE t."projectId" = ANY(${[...projectIds]})
        AND t."createdAt" >= ${since} AND t."createdAt" < ${until}
      ORDER BY t."createdAt", t."turnId"
      LIMIT ${limit + 1}
    `;
    return {
      rows: found.slice(0, limit).map((row) => ({
        status: row.status,
        error: row.error,
        createdAt: Number(row.createdAt),
        userId: row.userId,
        model: row.lastModel,
        failedToolCalls: failedToolCallsSchema.safeParse(row.failedToolCalls).data ?? [],
      })),
      truncated: found.length > limit,
    };
  }

  async findConversationTurnFactRows({
    projectId,
    conversationId: ConversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyTurnFactRow[]> {
    const turns = await this.prisma.langyConversationTurnProjection.findMany({
      where: { projectId, ConversationId },
      select: TURN_FACT_COLUMNS,
      orderBy: [{ CreatedAt: "asc" }, { TurnId: "asc" }],
    });
    return this.withOwners({ turns, projectIds: [projectId] });
  }

  async conversationExists({
    projectId,
    conversationId: ConversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<boolean> {
    const row = await this.prisma.langyConversationProjection.findFirst({
      where: { projectId, ConversationId },
      select: { id: true },
    });
    return row !== null;
  }

  /** Joins each turn to its conversation's owner and latest model, read in one query. */
  private async withOwners({
    turns,
    projectIds,
  }: {
    turns: TurnFactColumns[];
    projectIds: readonly string[];
  }): Promise<LangyTurnFactRow[]> {
    if (turns.length === 0) return [];
    const conversations = await this.prisma.langyConversationProjection.findMany({
      where: {
        projectId: { in: [...projectIds] },
        ConversationId: { in: [...new Set(turns.map((turn) => turn.ConversationId))] },
      },
      select: { projectId: true, ConversationId: true, UserId: true, LastModel: true },
    });
    const owners = new Map(
      conversations.map((row) => [`${row.projectId}:${row.ConversationId}`, row] as const),
    );
    return turns.map((turn) => {
      const owner = owners.get(`${turn.projectId}:${turn.ConversationId}`);
      return {
        projectId: turn.projectId,
        conversationId: turn.ConversationId,
        turnId: turn.TurnId,
        status: turn.Status,
        error: turn.Error,
        createdAt: Number(turn.CreatedAt),
        startedAt: turn.StartedAt === null ? null : Number(turn.StartedAt),
        endedAt: turn.EndedAt === null ? null : Number(turn.EndedAt),
        userId: owner?.UserId ?? null,
        model: owner?.LastModel ?? null,
        toolCalls: toolCallsSchema.safeParse(turn.ToolCalls).data ?? [],
      };
    });
  }

  async getVisibleById({
    id: ConversationId,
    projectId,
    userId,
    includeTeam = false,
  }: {
    id: string;
    projectId: string;
    userId: string;
    includeTeam?: boolean;
  }): Promise<LangyConversationRow> {
    const row = await this.prisma.langyConversationProjection.findFirst({
      where: {
        projectId,
        ConversationId,
        ArchivedAt: null,
        OR: visibleTo({ userId, includeTeam }),
      },
    });
    if (!row) throw new LangyConversationNotFoundError(ConversationId);
    return toRow(row);
  }

  async findOwnership({
    id: ConversationId,
    projectId,
    userId,
  }: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<LangyConversationOwnership> {
    const row = await this.prisma.langyConversationProjection.findUnique({
      // The compound key identifies the row to Prisma, while the explicit
      // tenant predicate is what the tenancy middleware can verify before the
      // query reaches Postgres. Keep both: one is a database selector, the
      // other is the app-layer isolation boundary.
      where: {
        projectId,
        projectId_ConversationId: { projectId, ConversationId },
      },
      select: { UserId: true, ArchivedAt: true, Visibility: true },
    });
    return langyConversationOwnershipOf({
      row: row
        ? { ownerUserId: row.UserId, archived: row.ArchivedAt !== null, visibility: row.Visibility }
        : null,
      userId,
    });
  }

  async findAllForUser({
    projectId,
    userId,
    teamRows,
    limit,
    cursor,
    query,
  }: {
    projectId: string;
    userId: string;
    teamRows?: LangyConversationListTeamRows;
    limit: number;
    cursor?: LangyConversationListCursor;
    query?: string;
  }): Promise<LangyConversationRow[]> {
    const and = [
      ...(teamRows === "none" ? [NOT_TEAM] : []),
      ...(cursor ? [afterCursor(cursor)] : []),
    ];
    const rows = await this.prisma.langyConversationProjection.findMany({
      where: {
        projectId,
        ArchivedAt: null,
        OR: visibleTo({ userId, includeTeam: teamRows === "all" }),
        ...(query ? { Title: { contains: query, mode: "insensitive" as const } } : {}),
        ...(and.length > 0 ? { AND: and } : {}),
      },
      orderBy: [{ LastActivityAt: { sort: "desc", nulls: "last" } }, { ConversationId: "desc" }],
      take: limit,
    });
    return rows.map(toRow);
  }

  async findVisibleTeamRowsByCreation({
    projectId,
    userId,
    limit,
    before,
    query,
  }: {
    projectId: string;
    userId: string;
    limit: number;
    before?: LangyConversationCreatedBefore;
    query?: string;
  }): Promise<LangyConversationRow[]> {
    const rows = await this.prisma.langyConversationProjection.findMany({
      where: {
        projectId,
        ArchivedAt: null,
        Visibility: LANGY_CONVERSATION_VISIBILITY.TEAM,
        UserId: userId,
        ...(query ? { Title: { contains: query, mode: "insensitive" as const } } : {}),
        ...(before ? { AND: [createdBefore(before)] } : {}),
      },
      orderBy: [{ CreatedAt: "desc" }, { ConversationId: "desc" }],
      take: limit,
    });
    return rows.map((row) => ({ ...toRow(row), cursorActivityAtMs: row.CreatedAt }));
  }

  async findRecentTeamConversationIds({
    projectId,
    limit,
  }: {
    projectId: string;
    limit: number;
  }): Promise<string[]> {
    const rows = await this.prisma.langyConversationProjection.findMany({
      where: { projectId, ArchivedAt: null, Visibility: LANGY_CONVERSATION_VISIBILITY.TEAM },
      orderBy: [{ LastActivityAt: { sort: "desc", nulls: "last" } }, { ConversationId: "desc" }],
      take: limit,
      select: { ConversationId: true },
    });
    return rows.map((row) => row.ConversationId);
  }

  /** Served by the unique index on (projectId, conversationId); the rest filters its rows. */
  async findRunConversationIds({
    projectId,
    sinceMs,
    limit,
  }: {
    projectId: string;
    sinceMs: number;
    limit: number;
  }): Promise<string[]> {
    const rows = await this.prisma.langyConversationProjection.findMany({
      where: { projectId, Origin: LANGY_CONVERSATION_ORIGIN.RUN, CreatedAt: { gte: sinceMs } },
      orderBy: [{ CreatedAt: "desc" }, { ConversationId: "desc" }],
      take: limit,
      select: { ConversationId: true },
    });
    return rows.map((row) => row.ConversationId);
  }

  async findActiveOwnedIds({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<string[]> {
    const rows = await this.prisma.langyConversationProjection.findMany({
      where: {
        projectId,
        UserId: userId,
        ArchivedAt: null,
        // A null visibility is a row folded before the column: private. `not` alone drops nulls.
        OR: [{ Visibility: null }, { Visibility: { not: LANGY_CONVERSATION_VISIBILITY.TEAM } }],
      },
      select: { ConversationId: true },
    });
    return rows.map((row: { ConversationId: string }) => row.ConversationId);
  }

  async getResumeState({
    projectId,
    conversationId: ConversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyConversationResumeState> {
    const row = await this.prisma.langyConversationProjection.findFirst({
      where: { projectId, ConversationId, ArchivedAt: null },
      select: { PendingHandoffToken: true, PendingHandoffTurnId: true, RunToken: true },
    });
    if (!row) throw new LangyConversationNotFoundError(ConversationId);
    return {
      pendingHandoff:
        row.PendingHandoffToken && row.PendingHandoffTurnId
          ? { token: row.PendingHandoffToken, turnId: row.PendingHandoffTurnId }
          : null,
      runToken: row.RunToken,
    };
  }

  async findCurrentTurnId({
    projectId,
    conversationId: ConversationId,
  }: {
    projectId: string;
    conversationId: string;
  }): Promise<string | null> {
    const row = await this.prisma.langyConversationProjection.findFirst({
      where: { projectId, ConversationId, ArchivedAt: null },
      select: { CurrentTurnId: true },
    });
    return row?.CurrentTurnId ?? null;
  }

  async hasAdmittedTurn({
    projectId,
    conversationId,
    userId,
  }: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<boolean> {
    const row = await this.prisma.langyTurnRequest.findFirst({
      where: { projectId, conversationId, userId },
      select: { id: true },
    });
    return row !== null;
  }

  async turnExists({
    projectId,
    conversationId: ConversationId,
    turnId: TurnId,
  }: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<boolean> {
    const row = await this.prisma.langyConversationTurnProjection.findFirst({
      where: { projectId, ConversationId, TurnId },
      select: { id: true },
    });
    return row !== null;
  }
}
