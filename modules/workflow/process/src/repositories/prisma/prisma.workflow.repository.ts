import { type Instant, nowInstant, toDate } from "@langwatch/time";
import {
  workflowDslSchema,
  workflowSchema,
  workflowVersionSchema,
  type Workflow,
  type WorkflowDsl,
  type WorkflowVersion,
  type WorkflowWithVersion,
  type WorkflowReference,
  WorkflowVersionTakenError,
} from "@langwatch/workflow-contract";
import { z } from "zod";

import {
  WorkflowRepository,
  type PersistWorkflowInput,
  type PersistWorkflowVersionInput,
  type WorkflowPersistenceTransaction,
  type WorkflowVersionHistoryRecord,
} from "../workflow.repository.ts";

/** Narrow database shape keeps generated Prisma types inside this directory. */
export type WorkflowDatabase = {
  workflow: {
    findFirst(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<unknown[]>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
    delete(args: unknown): Promise<unknown>;
  };
  workflowVersion: {
    findFirst(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<unknown[]>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<unknown>;
    deleteMany(args: unknown): Promise<unknown>;
  };
};

type WorkflowRow = Omit<
  Workflow,
  "latestVersionId" | "currentVersionId" | "publishedId" | "publishedById" | "copiedFromWorkflowId"
> & {
  latestVersionId?: string | null;
  currentVersionId?: string | null;
  publishedId?: string | null;
  publishedById?: string | null;
  copiedFromWorkflowId?: string | null;
};

type VersionRow = Omit<WorkflowVersion, "dsl"> & { dsl?: unknown };

const updateCountSchema = z.object({ count: z.number() });

/** Prisma's answer when a write hits the workflow's unique version number. */
const uniqueViolationSchema = z.object({
  code: z.literal("P2002"),
  meta: z.object({ target: z.unknown().optional() }).optional(),
});

/** A concurrent commit took the version number first: refused by name, not as a 500. */
function versionTakenOr(input: { workflowId: string; version: string }) {
  return (error: unknown): never => {
    const parsed = uniqueViolationSchema.safeParse(error);
    const target = JSON.stringify(parsed.data?.meta?.target ?? "version");
    if (parsed.success && target.includes("version")) {
      throw new WorkflowVersionTakenError({ workflowId: input.workflowId, version: input.version });
    }
    throw error;
  };
}

const workflowSummaryRowsSchema = z.array(z.object({ id: z.string(), name: z.string() }));
const workflowIdRowSchema = z.object({ id: z.string() });
const workflowProjectIdRowsSchema = z.array(z.object({ projectId: z.string() }));
const workflowVersionsRowSchema = z.object({ versions: z.array(z.unknown()) });

const mapWorkflow = (row: unknown): Workflow => {
  const value = row as WorkflowRow;
  return workflowSchema.parse({
    ...value,
    latestVersionId: value.latestVersionId ?? null,
    currentVersionId: value.currentVersionId ?? null,
    publishedId: value.publishedId ?? null,
    publishedById: value.publishedById ?? null,
    copiedFromWorkflowId: value.copiedFromWorkflowId ?? null,
  });
};

const mapVersion = (row: unknown, includeDsl = true): WorkflowVersion => {
  const value = row as VersionRow;
  return workflowVersionSchema.parse({
    ...value,
    dsl: includeDsl
      ? workflowDslSchema.parse(value.dsl)
      : { name: "", version: value.version, nodes: [], edges: [] },
  });
};

export class PrismaWorkflowRepository extends WorkflowRepository {
  async findSummaries(input: {
    projectId: string;
    workflowIds: string[];
  }): Promise<{ id: string; name: string }[]> {
    const rows = await this.database.workflow.findMany({
      where: { id: { in: input.workflowIds }, projectId: input.projectId, archivedAt: null },
      select: { id: true, name: true },
    });

    return workflowSummaryRowsSchema.parse(rows);
  }

  async archiveLinked(input: WorkflowReference): Promise<{ id: string }> {
    const row = await this.database.workflow.update({
      where: { id: input.workflowId, projectId: input.projectId },
      data: { archivedAt: toDate(nowInstant()) },
      select: { id: true },
    });

    return workflowIdRowSchema.parse(row);
  }

  async deleteUncommitted(input: WorkflowReference): Promise<void> {
    const where = { workflowId: input.workflowId, projectId: input.projectId };
    await this.database.workflow.update({
      where: { id: input.workflowId, projectId: input.projectId },
      data: { currentVersionId: null, latestVersionId: null },
    });
    // Clear version pointers and parentage before deleting (foreign key constraints).
    await this.database.workflowVersion.updateMany({ where, data: { parentId: null } });
    await this.database.workflowVersion.deleteMany({ where });
    await this.database.workflow.delete({
      where: { id: input.workflowId, projectId: input.projectId },
    });
  }

  static create(options: { database: WorkflowDatabase }): PrismaWorkflowRepository {
    return new PrismaWorkflowRepository(options.database);
  }

  private constructor(private readonly database: WorkflowDatabase) {
    super();
  }

  async findById(input: {
    id: string;
    projectId: string;
    includeVersion?: boolean;
    includeArchived?: boolean;
  }): Promise<WorkflowWithVersion | null> {
    const row = await this.database.workflow.findFirst({
      where: {
        id: input.id,
        projectId: input.projectId,
        ...(input.includeArchived ? {} : { archivedAt: null }),
      },
      ...(input.includeVersion ? { include: { currentVersion: true, latestVersion: true } } : {}),
    });
    if (!row) return null;
    const value = row as { currentVersion?: unknown; latestVersion?: unknown };
    return {
      ...mapWorkflow(row),
      ...(input.includeVersion
        ? {
            currentVersion: value.currentVersion ? mapVersion(value.currentVersion) : null,
            latestVersion: value.latestVersion ? mapVersion(value.latestVersion) : null,
          }
        : {}),
    };
  }

  async findProjectIds(): Promise<string[]> {
    const rows = await this.database.workflow.findMany({
      where: { archivedAt: null },
      select: { projectId: true },
      distinct: ["projectId"],
    });
    return workflowProjectIdRowsSchema.parse(rows).map((row) => row.projectId);
  }

  async findAll(input: { projectId: string }): Promise<Workflow[]> {
    const rows = await this.database.workflow.findMany({
      where: { projectId: input.projectId, archivedAt: null },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(mapWorkflow);
  }

  async findEvaluators(input: {
    projectId: string;
  }): Promise<(Workflow & { versions: WorkflowVersion[] })[]> {
    const rows = await this.database.workflow.findMany({
      where: { projectId: input.projectId, isEvaluator: true },
      include: { versions: true },
    });

    return rows.map((row) => ({
      ...mapWorkflow(row),
      versions: workflowVersionsRowSchema.parse(row).versions.map((version) => mapVersion(version)),
    }));
  }

  async findVersions(input: {
    workflowId: string;
    projectId: string;
    includeDsl?: boolean;
  }): Promise<WorkflowVersion[]> {
    const rows = await this.database.workflowVersion.findMany({
      where: { workflowId: input.workflowId, projectId: input.projectId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => mapVersion(row, input.includeDsl !== false));
  }

  async findVersionHistory(input: {
    workflowId: string;
    projectId: string;
    includeDsl: boolean;
  }): Promise<WorkflowVersionHistoryRecord[]> {
    const rows = await this.database.workflowVersion.findMany({
      where: { workflowId: input.workflowId, projectId: input.projectId },
      select: {
        id: true,
        version: true,
        autoSaved: true,
        commitMessage: true,
        updatedAt: true,
        ...(input.includeDsl ? { dsl: true } : {}),
        parent: {
          select: { id: true, version: true, commitMessage: true },
        },
        author: { select: { name: true, image: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => {
      const value = row as WorkflowVersionHistoryRecord & { dsl?: unknown };
      return {
        id: value.id,
        version: value.version,
        autoSaved: value.autoSaved,
        commitMessage: value.commitMessage,
        updatedAt: value.updatedAt,
        ...(input.includeDsl ? { dsl: workflowDslSchema.parse(value.dsl) } : {}),
        parent: value.parent,
        author: value.author,
      };
    });
  }

  async findVersionById(input: { id: string; projectId: string }): Promise<WorkflowVersion | null> {
    const row = await this.database.workflowVersion.findFirst({
      where: { id: input.id, projectId: input.projectId },
    });
    return row ? mapVersion(row) : null;
  }

  async findVersion(input: {
    id: string;
    workflowId: string;
    projectId: string;
  }): Promise<WorkflowVersion | null> {
    const row = await this.database.workflowVersion.findFirst({
      where: { id: input.id, workflowId: input.workflowId, projectId: input.projectId },
    });
    return row ? mapVersion(row) : null;
  }

  async findPublishedVersion(input: {
    workflowId: string;
    projectId: string;
    versionId?: string;
  }): Promise<WorkflowVersion | null> {
    const workflow = (await this.database.workflow.findFirst({
      where: { id: input.workflowId, projectId: input.projectId, archivedAt: null },
      select: { publishedId: true },
    })) as { publishedId?: string | null } | null;
    const id = input.versionId ?? workflow?.publishedId;
    if (!id) return null;
    return this.findVersion({
      id,
      workflowId: input.workflowId,
      projectId: input.projectId,
    });
  }

  async createWorkflow(input: PersistWorkflowInput): Promise<WorkflowWithVersion> {
    return {
      ...mapWorkflow(await this.database.workflow.create({ data: input })),
      currentVersion: null,
      latestVersion: null,
    };
  }

  async updateWorkflow(
    input: { id: string; projectId: string; data: Record<string, unknown> },
    transaction?: WorkflowPersistenceTransaction,
  ): Promise<Workflow> {
    const client = (transaction as WorkflowDatabase | undefined) ?? this.database;
    return mapWorkflow(
      await client.workflow.update({
        where: { id: input.id, projectId: input.projectId },
        data: input.data,
      }),
    );
  }

  async createVersion(input: PersistWorkflowVersionInput): Promise<WorkflowVersion> {
    return mapVersion(
      await this.database.workflowVersion
        .create({ data: { ...input, dsl: input.dsl } })
        .catch(versionTakenOr(input)),
    );
  }

  async updateAutoSavedVersion(
    input: PersistWorkflowVersionInput & { id: string },
  ): Promise<WorkflowVersion> {
    return mapVersion(
      await this.database.workflowVersion
        .update({
          where: { id: input.id, projectId: input.projectId },
          data: { ...input, id: undefined },
        })
        .catch(versionTakenOr(input)),
    );
  }

  async updateVersionDslIfUnchanged(input: {
    id: string;
    projectId: string;
    dsl: WorkflowDsl;
    updatedAt: Instant;
  }): Promise<boolean> {
    const written = await this.database.workflowVersion.updateMany({
      where: { id: input.id, projectId: input.projectId, updatedAt: toDate(input.updatedAt) },
      data: { dsl: input.dsl },
    });

    return updateCountSchema.parse(written).count === 1;
  }

  async setVersionPointers(input: {
    id: string;
    projectId: string;
    currentVersionId: string;
    latestVersionId?: string | null;
  }): Promise<void> {
    await this.database.workflow.update({
      where: { id: input.id, projectId: input.projectId },
      data: {
        currentVersionId: input.currentVersionId,
        ...(input.latestVersionId !== undefined ? { latestVersionId: input.latestVersionId } : {}),
      },
    });
  }

  async publish(
    input: { id: string; projectId: string; versionId: string; actorId?: string },
    transaction?: WorkflowPersistenceTransaction,
  ): Promise<Workflow> {
    const client = (transaction as WorkflowDatabase | undefined) ?? this.database;
    return mapWorkflow(
      await client.workflow.update({
        where: { id: input.id, projectId: input.projectId },
        data: {
          publishedId: input.versionId,
          ...(input.actorId ? { publishedById: input.actorId } : {}),
        },
      }),
    );
  }

  async findCopies(input: { workflowId: string; projectId: string }): Promise<Workflow[]> {
    const rows = await this.database.workflow.findMany({
      where: { copiedFromWorkflowId: input.workflowId, archivedAt: null },
    });
    return rows.map(mapWorkflow);
  }
}
