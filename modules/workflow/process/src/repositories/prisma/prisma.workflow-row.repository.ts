/**
 * Writes the bare workflow row a Studio copy lands in. Moved unchanged from
 * the platform app's `runtime/app/features/workflow.ts`: one create against
 * the workflow table, with the draft as the row.
 */
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import type {
  WorkflowModelCount,
  WorkflowModelUse,
  WorkflowShuttingDownModels,
  WorkflowUsageCount,
} from "@langwatch/workflow-contract";

import {
  countWorkflowsByModel,
  findWorkflowsOnModels,
  runningModelsOf,
  type WorkflowVersionOnModels,
} from "../../rules/workflow-models.rules.ts";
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

/**
 * Joins a version `v` to the parts of its graph that can name a model, so no dataset leaves the
 * database, and keeps only the versions that name one of the models anywhere.
 */
const graphNaming = (models: readonly string[]) => Prisma.sql`
      CROSS JOIN LATERAL (
        SELECT jsonb_strip_nulls(jsonb_build_object(
          'spec_version', v."dsl"->'spec_version',
          'default_llm', v."dsl"->'default_llm',
          'nodes', jsonb_agg(jsonb_build_object(
            'id', node->'id',
            'type', node->'type',
            'data', jsonb_build_object(
              'llm', node->'data'->'llm',
              'parameters', jsonb_path_query_array(node, '$.data.parameters[*] ? (@.type == "llm")')
            )
          ))
        )) AS "dsl"
        FROM jsonb_path_query(v."dsl", '$.nodes[*]') node
      ) graph
      WHERE jsonb_path_exists(
        v."dsl",
        '$.**.model ? (@ == $models[*])',
        jsonb_build_object('models', to_jsonb(${[...models]}::text[]))
      )`;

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

  async countByModel(input: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelCount[]> {
    return countWorkflowsByModel(await this.findOnModels(input));
  }

  async findOnModels({
    models,
    pinnedVersionIds,
    publishedOnly = false,
  }: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelUse[]> {
    const versions = await this.database.$queryRaw<WorkflowVersionOnModels[]>`
      WITH run AS (
        SELECT w."id" AS "workflowId", w."projectId", w."name",
          unnest(
            CASE WHEN ${publishedOnly} THEN ARRAY[w."publishedId"]
              ELSE ARRAY[w."latestVersionId", w."currentVersionId", w."publishedId"] END
          ) AS "versionId"
        FROM "Workflow" w
        WHERE w."archivedAt" IS NULL
        UNION
        SELECT w."id", w."projectId", w."name", v."id"
        FROM "WorkflowVersion" v
        JOIN "Workflow" w ON w."id" = v."workflowId" AND w."archivedAt" IS NULL
        WHERE v."id" = ANY(${[...pinnedVersionIds]}::text[])
          AND (NOT ${publishedOnly} OR w."publishedId" IS NOT NULL)
      )
      SELECT run."versionId", run."workflowId", run."projectId", run."name", graph."dsl"
      FROM run
      JOIN "WorkflowVersion" v ON v."id" = run."versionId"
      ${graphNaming(models)}
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return findWorkflowsOnModels({ versions, models, pinnedVersionIds });
  }

  async findRunningModels({
    projectId,
    models,
  }: {
    projectId: string;
    models: readonly string[];
  }): Promise<WorkflowShuttingDownModels[]> {
    const versions = await this.database.$queryRaw<
      Pick<WorkflowVersionOnModels, "workflowId" | "dsl">[]
    >`
      SELECT v."workflowId", graph."dsl"
      FROM "Workflow" w
      JOIN "WorkflowVersion" v
        ON v."id" = COALESCE(w."publishedId", w."latestVersionId", w."currentVersionId")
        AND v."projectId" = ${projectId}
      ${graphNaming(models)}
        AND w."projectId" = ${projectId}
        AND w."archivedAt" IS NULL
    `;
    return runningModelsOf({ versions, models });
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
