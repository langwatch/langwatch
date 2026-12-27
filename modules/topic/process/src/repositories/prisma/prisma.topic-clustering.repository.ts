import { CostType, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate } from "@langwatch/time";

import { maxDailySpend } from "../../rules/topic-move.rules.ts";
import {
  TopicClusteringRepository,
  type TopicClusteringSeedTopicRow,
} from "../topic-clustering.repository.ts";
import type { TopicDatabase } from "./prisma.topic.repository.ts";

// Prisma capability consumed by Topic's private persistence adapters; named to keep
// client's exact generated shape out of this package's contract.
export type TopicClusteringDatabase = Pick<
  PrismaClient,
  "$transaction" | "cost" | "project" | "topicModelProjection"
> &
  TopicDatabase;

/** Prisma-backed {@link TopicClusteringRepository}. */
export class PrismaTopicClusteringRepository extends TopicClusteringRepository {
  private constructor(private readonly prisma: TopicClusteringDatabase) {
    super();
  }

  static create(options: { database: TopicClusteringDatabase }): PrismaTopicClusteringRepository {
    return new PrismaTopicClusteringRepository(options.database);
  }

  async findMaxDailyClusteringSpend(params: {
    projectId: string;
    sinceMs: number;
  }): Promise<number> {
    const rows = await this.prisma.cost.findMany({
      where: {
        projectId: params.projectId,
        costType: CostType.CLUSTERING,
        createdAt: { gte: new Date(params.sinceMs) },
      },
      select: { amount: true, createdAt: true },
    });
    return maxDailySpend(
      rows.map((row) => ({ amount: row.amount, atMs: row.createdAt.getTime() })),
    );
  }

  async findTopicModelCursor(
    projectId: string,
  ): Promise<{ id: string; occurredAtMs: number } | null> {
    const cursor = await this.prisma.topicModelProjection.findUnique({
      where: { projectId },
      select: { id: true, OccurredAt: true },
    });
    return cursor ? { id: cursor.id, occurredAtMs: cursor.OccurredAt } : null;
  }

  async findSeedTopicRows(projectId: string): Promise<TopicClusteringSeedTopicRow[]> {
    const rows = await this.prisma.topic.findMany({
      where: { projectId },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      embeddingsModel: row.embeddings_model,
      centroid: row.centroid as number[],
      p95Distance: row.p95Distance,
      automaticallyGenerated: row.automaticallyGenerated,
      createdAt: fromDate(row.createdAt),
    }));
  }

  async findProjectsWithTopicsPage(params: {
    afterId: string | null;
    take: number;
  }): Promise<{ id: string }[]> {
    return this.prisma.project.findMany({
      where: {
        topics: { some: {} },
        ...(params.afterId ? { id: { gt: params.afterId } } : {}),
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take: params.take,
    });
  }

  async findOwnedTopicModelProjectIds(projectIds: string[]): Promise<string[]> {
    const rows = await this.prisma.topicModelProjection.findMany({
      where: { projectId: { in: projectIds } },
      select: { projectId: true },
    });
    return rows.map((row) => row.projectId);
  }
}
