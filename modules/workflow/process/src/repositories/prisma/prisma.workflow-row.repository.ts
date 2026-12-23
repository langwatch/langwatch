/**
 * Writes the bare workflow row a Studio copy lands in. Moved unchanged from
 * the platform app's `runtime/app/features/workflow.ts`: one create against
 * the workflow table, with the draft as the row.
 */
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { WorkflowModelCount, WorkflowUsageCount } from "@langwatch/workflow-contract";

import { WorkflowRowRepository, type WorkflowRowDraft } from "../workflow-row.repository.ts";

/** The one table this repository writes, named structurally, and the raw read over versions. */
export type WorkflowRowDatabase = Pick<PrismaClient, "$queryRaw"> & {
  workflow: {
    create(input: { data: WorkflowRowDraft }): Promise<unknown>;
    count(input: {
      where: { projectId: { in: string[] }; createdAt?: { gte: Date } };
    }): Promise<number>;
    findFirst(input: {
      where: { projectId: { in: string[] } };
      orderBy: { createdAt: "asc" };
      select: { createdAt: true };
    }): Promise<{ createdAt: Date } | null>;
  };
};

/** The model of every `llm` parameter of every node. */
const WORKFLOW_MODEL_PATH = '$.nodes[*].data.parameters[*] ? (@.type == "llm").value.model';

export class WorkflowRowPrismaRepository extends WorkflowRowRepository {
  static create(options: { database: WorkflowRowDatabase }): WorkflowRowPrismaRepository {
    return new WorkflowRowPrismaRepository(options.database);
  }

  private constructor(private readonly database: WorkflowRowDatabase) {
    super();
  }

  async create(input: WorkflowRowDraft): Promise<void> {
    await this.database.workflow.create({ data: input });
  }

  countByModel({ models }: { models: readonly string[] }): Promise<WorkflowModelCount[]> {
    return this.database.$queryRaw<WorkflowModelCount[]>`
      SELECT m."model", w."projectId", COUNT(DISTINCT w."id")::int AS "workflows"
      FROM "Workflow" w
      JOIN "WorkflowVersion" v
        ON v."id" IN (w."latestVersionId", w."currentVersionId", w."publishedId")
      CROSS JOIN LATERAL (
        SELECT jsonb_path_query(v."dsl", ${WORKFLOW_MODEL_PATH}::jsonpath) #>> '{}' AS "model"
        UNION
        SELECT v."dsl"->'default_llm'->>'model'
      ) m
      WHERE w."archivedAt" IS NULL AND m."model" = ANY(${[...models]})
      GROUP BY 1, 2
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<WorkflowUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [workflows, first] = await Promise.all([
      this.database.workflow.count({
        where: since === undefined ? scope : { ...scope, createdAt: { gte: new Date(since) } },
      }),
      this.database.workflow.findFirst({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    return { workflows, ...(first ? { firstWorkflowAt: first.createdAt.getTime() } : {}) };
  }
}
