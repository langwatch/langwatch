import { generate } from "@langwatch/ksuid";
import { CostReferenceType, CostType, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate } from "@langwatch/time";

import { maxDailySpend } from "../../rules/topic-move.rules.ts";
import {
  TopicClusteringRepository,
  type TopicClusteringModelRow,
  type TopicClusteringSeedTopicRow,
  type TopicClusteringTopicIndexRow,
} from "../topic-clustering.repository.ts";
import type { TopicDatabase } from "./prisma.topic.repository.ts";

// Prisma capability consumed by Topic's private persistence adapters; named to keep
// client's exact generated shape out of this package's contract.
export type TopicClusteringDatabase = Pick<
  PrismaClient,
  "$transaction" | "cost" | "processManagerInstance" | "project" | "topicModelProjection"
> &
  TopicDatabase;

/**
 * The app's KSUID resource for a cost row (`KSUID_RESOURCES.COST`). The
 * literal rather than the app's constant table: the prefix is part of the id
 * format already written to the database, so it belongs with the writer.
 */
const COST_KSUID_RESOURCE = "cost";

/** Prisma-backed {@link TopicClusteringRepository}. */
export class PrismaTopicClusteringRepository extends TopicClusteringRepository {
  private constructor(private readonly prisma: TopicClusteringDatabase) {
    super();
  }

  static create(options: { database: TopicClusteringDatabase }): PrismaTopicClusteringRepository {
    return new PrismaTopicClusteringRepository(options.database);
  }

  async findProject(projectId: string): Promise<{ id: string } | null> {
    return this.prisma.project.findUnique({ where: { id: projectId } });
  }

  async findTopicIndexRows(projectId: string): Promise<TopicClusteringTopicIndexRow[]> {
    const rows = await this.prisma.topic.findMany({
      where: { projectId },
      select: { id: true, parentId: true, createdAt: true },
    });
    return rows.map((row) => ({ ...row, createdAt: fromDate(row.createdAt) }));
  }

  async findModelTopics(projectId: string): Promise<TopicClusteringModelRow[]> {
    const rows = await this.prisma.topic.findMany({
      where: { projectId, parentId: null },
      select: { id: true, name: true, centroid: true, p95Distance: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      centroid: row.centroid as number[],
      p95Distance: row.p95Distance,
      parentId: null,
    }));
  }

  async findModelSubtopics(projectId: string): Promise<TopicClusteringModelRow[]> {
    const rows = await this.prisma.topic.findMany({
      where: { projectId, parentId: { not: null } },
      select: { id: true, name: true, centroid: true, p95Distance: true, parentId: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      centroid: row.centroid as number[],
      p95Distance: row.p95Distance,
      parentId: row.parentId,
    }));
  }

  async recordClusteringCost(params: {
    projectId: string;
    amount: number;
    currency: "USD" | "EUR";
    tracesCount: number;
    topicsCount: number;
    subtopicsCount: number;
    isIncremental: boolean;
  }): Promise<void> {
    await this.prisma.cost.create({
      data: {
        id: generate(COST_KSUID_RESOURCE).toString(),
        projectId: params.projectId,
        costType: CostType.CLUSTERING,
        costName: "Topics Clustering",
        referenceType: CostReferenceType.PROJECT,
        referenceId: params.projectId,
        amount: params.amount,
        currency: params.currency,
        extraInfo: {
          traces_count: params.tracesCount,
          topics_count: params.topicsCount,
          subtopics_count: params.subtopicsCount,
          is_incremental: params.isIncremental,
        },
      },
    });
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

  async findEligibleProjectsPage(params: {
    afterId: string | null;
    take: number;
  }): Promise<{ id: string }[]> {
    return this.prisma.project.findMany({
      where: {
        firstMessage: true,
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
