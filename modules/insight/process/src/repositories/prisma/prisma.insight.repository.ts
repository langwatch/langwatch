import {
  type InsightEntry,
  InsightNotFoundError,
  type InsightRecord,
  type InsightTurnSource,
} from "@langwatch/insight-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { Prisma } from "@langwatch/prisma-client/generated";

import { insightTurnSourceKey } from "../../rules/insight-turn-source-key.rules.ts";
import type { InsightRepository, InsightTeamReaders } from "../insight.repository.ts";
import {
  type InsightReaderRow,
  type InsightRow,
  insightEntryFromRows,
  insightReaderStateFromRow,
  insightRecordFromRow,
} from "./prisma.insight.mapper.ts";

/**
 * The person rows one person owns. A row folded before the owner column existed, or by an image
 * that does not know it, holds no owner: whoever filed it owns it. A team row is nobody's and
 * names neither an owner nor a filer (ADR-006, decision 11).
 */
function ownedBy(userId: string): Prisma.InsightProjectionWhereInput {
  return {
    audience: "person",
    OR: [{ ownerUserId: userId }, { ownerUserId: null, filedByUserId: userId }],
  };
}

const TEAM: Prisma.InsightProjectionWhereInput = { audience: "team" };

/**
 * The inbox and team reads: the insights first, then the readers' rows for them, joined here
 * because both tables are this module's own. Every query carries `projectId` and either the owner
 * or the team audience, so another person's insight and an unknown id take the same path.
 */
export class PrismaInsightRepository
  extends PrismaRepository.for("InsightProjection", "InsightReaderProjection")
  implements InsightRepository
{
  static readonly create = this.factory((prisma) => new PrismaInsightRepository(prisma));

  async findForReader({
    projectId,
    userId,
    limit,
  }: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]> {
    return this.entriesFor({ projectId, userId, where: ownedBy(userId), limit });
  }

  async getForReader({
    projectId,
    insightId,
    userId,
  }: {
    projectId: string;
    insightId: string;
    userId: string;
  }): Promise<InsightEntry> {
    const insight = await this.prisma.insightProjection.findFirst({
      where: { id: insightId, projectId, OR: [TEAM, ownedBy(userId)] },
    });
    if (!insight) throw new InsightNotFoundError(insightId);
    const reader = await this.prisma.insightReaderProjection.findFirst({
      where: { projectId, insightId, userId },
    });
    return insightEntryFromRows({ insight, reader: reader ?? undefined });
  }

  async findTeamForReader({
    projectId,
    userId,
    limit,
  }: {
    projectId: string;
    userId: string;
    limit: number;
  }): Promise<InsightEntry[]> {
    return this.entriesFor({ projectId, userId, where: TEAM, limit });
  }

  async findTeamReaders({
    projectId,
    insightIds,
    turnSource,
    limit,
  }: {
    projectId: string;
    insightIds?: readonly string[];
    turnSource?: InsightTurnSource;
    limit: number;
  }): Promise<InsightTeamReaders[]> {
    const insights = await this.prisma.insightProjection.findMany({
      where: {
        projectId,
        ...TEAM,
        id: insightIds && { in: [...insightIds] },
        turnSourceKey: turnSource && insightTurnSourceKey(turnSource),
      },
      orderBy: { filedAt: "desc" },
      take: limit,
      select: { id: true },
    });
    if (insights.length === 0) return [];
    const readers = await this.prisma.insightReaderProjection.findMany({
      where: { projectId, insightId: { in: insights.map((insight) => insight.id) } },
      orderBy: { userId: "asc" },
    });
    return insights.map(({ id }) => ({
      insightId: id,
      members: readers
        .filter((reader) => reader.insightId === id)
        .map((reader) => ({ userId: reader.userId, ...insightReaderStateFromRow(reader) })),
    }));
  }

  async findTeamBySource({
    projectId,
    turnSource,
  }: {
    projectId: string;
    turnSource: InsightTurnSource;
  }): Promise<InsightRecord[]> {
    const insights = await this.prisma.insightProjection.findMany({
      where: { projectId, ...TEAM, turnSourceKey: insightTurnSourceKey(turnSource) },
      orderBy: { filedAt: "desc" },
    });
    return insights.map(insightRecordFromRow);
  }

  private async entriesFor({
    projectId,
    userId,
    where,
    limit,
  }: {
    projectId: string;
    userId: string;
    where: Prisma.InsightProjectionWhereInput;
    limit: number;
  }): Promise<InsightEntry[]> {
    const insights: InsightRow[] = await this.prisma.insightProjection.findMany({
      where: { projectId, ...where },
      orderBy: { filedAt: "desc" },
      take: limit,
    });
    if (insights.length === 0) return [];
    const readers: InsightReaderRow[] = await this.prisma.insightReaderProjection.findMany({
      where: { projectId, userId, insightId: { in: insights.map((insight) => insight.id) } },
    });
    const readerByInsight = new Map(readers.map((reader) => [reader.insightId, reader]));
    return insights.map((insight) =>
      insightEntryFromRows({ insight, reader: readerByInsight.get(insight.id) }),
    );
  }
}
