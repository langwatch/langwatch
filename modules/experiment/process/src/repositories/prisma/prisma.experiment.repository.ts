import {
  EXPERIMENT_LIST_KINDS,
  experimentRowWithoutHttpCredentials,
  experimentSchema,
  ExperimentNotFoundError,
  ExperimentTypeMismatchError,
  ExperimentVersionNotFoundError,
  type Experiment,
  type ExperimentKind,
  type ExperimentListKind,
  type ExperimentPage,
  type ExperimentType,
  type ExperimentUsageCount,
  type SaveExperimentInput,
  type WorkbenchActor,
  type WorkbenchStateView,
  type WorkbenchVersionSummary,
  workbenchStateWithoutHttpCredentials,
} from "@langwatch/experiment-contract";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { toDate, type Instant } from "@langwatch/time";

import { isEvaluationsWorkbench } from "../../rules/experiment-workbench-type.rules.ts";
import {
  ArchivedExperimentWriteError,
  ExperimentRepository,
  type EvaluationsListPageQuery,
  type ExperimentRowState,
  type WorkbenchWriteResult,
} from "../experiment.repository.ts";

/**
 * Only what this repository touches, so composition names the slice it needs
 * rather than the whole generated client.
 */
export type ExperimentDatabase = Pick<
  PrismaClient,
  "experiment" | "experimentVersion" | "$transaction" | "$queryRaw" | "$executeRaw"
>;

const mapExperiment = (row: unknown): Experiment =>
  experimentSchema.parse(experimentRowWithoutHttpCredentials(row));

const isLegacyTaskSql = Prisma.sql`("workbenchState" IS NOT NULL AND jsonb_typeof("workbenchState") = 'object' AND COALESCE("workbenchState" ->> 'task' = 'real_time', false))`;
const hasKnownTaskSql = Prisma.sql`("workbenchState" IS NOT NULL AND jsonb_typeof("workbenchState") = 'object' AND COALESCE("workbenchState" ->> 'task' IN ('real_time', 'llm_app', 'prompt_creation', 'custom_evaluator', 'scan'), false))`;
const taskKindSql = (task: string): Prisma.Sql =>
  Prisma.sql`("workbenchState" IS NOT NULL AND jsonb_typeof("workbenchState") = 'object' AND "workbenchState" ->> 'task' = ${task})`;
const typeKindSql = (type: ExperimentType): Prisma.Sql =>
  Prisma.sql`("type"::text = ${type} AND NOT ${hasKnownTaskSql})`;

const KIND_CONDITIONS: Record<ExperimentListKind, Prisma.Sql> = {
  SDK: typeKindSql("BATCH_EVALUATION_V2"),
  "Batch experiment": typeKindSql("BATCH_EVALUATION"),
  "DSPy optimization": typeKindSql("DSPY"),
  Workbench: typeKindSql("EVALUATIONS_V3"),
  "Legacy live workflow": taskKindSql("real_time"),
  "LLM app experiment": taskKindSql("llm_app"),
  "Prompt experiment": taskKindSql("prompt_creation"),
  "Evaluator experiment": taskKindSql("custom_evaluator"),
  "Vulnerability scan": taskKindSql("scan"),
};

const escapeLikePattern = (value: string): string =>
  value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

/** The saved workbench state reduced to its task, as the list row carries it. */
const taskOnlyWorkbenchStateSql = Prisma.sql`
  CASE
    WHEN "workbenchState" IS NULL THEN NULL
    WHEN "workbenchState" = 'null'::jsonb
      OR "workbenchState" = 'false'::jsonb
      OR "workbenchState" = '0'::jsonb
      OR "workbenchState" = '""'::jsonb THEN NULL
    WHEN jsonb_typeof("workbenchState") = 'object' THEN
      CASE
        WHEN jsonb_typeof("workbenchState" -> 'task') = 'string'
          THEN jsonb_build_object('task', "workbenchState" -> 'task')
        ELSE '{}'::jsonb
      END
    ELSE '{}'::jsonb
  END`;

const evaluationsListFilters = Pick<
  EvaluationsListPageQuery,
  "projectId" | "search" | "kinds" | "experimentIds"
>;

const evaluationsListWhere = (input: evaluationsListFilters): Prisma.Sql => {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`"projectId" = ${input.projectId}`,
    Prisma.sql`"archivedAt" IS NULL`,
    Prisma.sql`NOT ${isLegacyTaskSql}`,
  ];
  if (input.experimentIds !== undefined) {
    if (input.experimentIds.length === 0) return Prisma.sql`FALSE`;
    conditions.push(Prisma.sql`"id" IN (${Prisma.join([...input.experimentIds])})`);
  }
  if (input.kinds !== undefined && input.kinds.length > 0) {
    conditions.push(
      Prisma.sql`(${Prisma.join(
        input.kinds.map((kind) => KIND_CONDITIONS[kind]),
        " OR ",
      )})`,
    );
  }
  const needle = input.search?.trim().toLowerCase();
  if (needle) {
    const pattern = `%${escapeLikePattern(needle)}%`;
    const matches: Prisma.Sql[] = [
      Prisma.sql`"name" ILIKE ${pattern}`,
      Prisma.sql`"slug" ILIKE ${pattern}`,
      ...EXPERIMENT_LIST_KINDS.filter((kind) => kind.toLowerCase().includes(needle)).map(
        (kind) => KIND_CONDITIONS[kind],
      ),
    ];
    conditions.push(Prisma.sql`(${Prisma.join(matches, " OR ")})`);
  }
  return Prisma.sql`${Prisma.join(conditions, " AND ")}`;
};

export class PrismaExperimentRepository extends ExperimentRepository {
  static create(database: ExperimentDatabase): PrismaExperimentRepository {
    return new PrismaExperimentRepository(database);
  }

  private constructor(private readonly database: ExperimentDatabase) {
    super();
  }

  async findById(input: { id: string; projectId: string }): Promise<Experiment | null> {
    const row = await this.database.experiment.findFirst({
      where: { ...input, archivedAt: null },
    });
    return row ? mapExperiment(row) : null;
  }

  async findBySlug(input: {
    slug: string;
    projectId: string;
    type?: ExperimentType;
  }): Promise<Experiment | null> {
    const row = await this.database.experiment.findFirst({
      where: { ...input, archivedAt: null },
    });
    return row ? mapExperiment(row) : null;
  }

  async findAll(input: { projectId: string }): Promise<Experiment[]> {
    const rows = await this.database.experiment.findMany({
      where: { projectId: input.projectId, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
    return rows.map(mapExperiment);
  }

  async findPage(input: { projectId: string; skip: number; take: number }): Promise<Experiment[]> {
    const rows = await this.database.experiment.findMany({
      where: { projectId: input.projectId, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: input.skip,
      take: input.take,
    });
    return rows.map(mapExperiment);
  }

  async findEvaluationsListPage(input: EvaluationsListPageQuery): Promise<ExperimentPage> {
    if (input.experimentIds?.length === 0) return { experiments: [], totalHits: 0 };
    const where = evaluationsListWhere(input);
    const skip = Math.max(0, Math.trunc(input.skip));
    const take = Math.max(0, Math.trunc(input.take));
    const [countRows, rows] = await this.database.$transaction(async (transaction) => {
      const [countRows, rows] = await Promise.all([
        transaction.$queryRaw<Array<{ totalHits: number }>>(Prisma.sql`
          SELECT COUNT(*)::int AS "totalHits"
            FROM "Experiment"
           WHERE ${where}
        `),
        transaction.$queryRaw<unknown[]>(Prisma.sql`
          SELECT "id", "name", "type", "slug", "projectId", "workflowId",
                 "createdAt", "updatedAt", "archivedAt", "workbenchVersion",
               ${taskOnlyWorkbenchStateSql} AS "workbenchState"
          FROM "Experiment"
           WHERE ${where}
           ORDER BY "updatedAt" DESC, "id" DESC
           LIMIT ${take} OFFSET ${skip}
        `),
      ]);
      return [countRows, rows] as const;
    });
    return {
      experiments: rows.map(mapExperiment),
      totalHits: Number(countRows[0]?.totalHits ?? 0),
    };
  }

  /**
   * The list's project/search/kind filter set as ids, before status filtering or paging. The
   * status path reads run summaries for these ids only, so a page or name/kind filter narrows the
   * run-history scan instead of reading the whole project.
   */
  async findEvaluationsListCandidateIds(input: {
    projectId: string;
    search?: string | undefined;
    kinds?: readonly ExperimentListKind[] | undefined;
  }): Promise<string[]> {
    const where = evaluationsListWhere(input);
    const rows = await this.database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
        FROM "Experiment"
       WHERE ${where}
       ORDER BY "updatedAt" DESC, "id" DESC
    `);
    return rows.map((row) => row.id);
  }

  async count(input: { projectId: string }): Promise<number> {
    return this.database.experiment.count({
      where: { projectId: input.projectId, archivedAt: null },
    });
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<ExperimentUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [experiments, first] = await Promise.all([
      this.database.experiment.count({
        where: since === undefined ? scope : { ...scope, createdAt: { gte: new Date(since) } },
      }),
      this.database.experiment.findFirst({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    return { experiments, ...(first ? { firstExperimentAt: first.createdAt.getTime() } : {}) };
  }

  async findKinds({
    projectId,
    slug,
  }: {
    projectId: string;
    slug?: string;
  }): Promise<ExperimentKind[]> {
    const rows = await this.database.experiment.findMany({
      where: { projectId, archivedAt: null, ...(slug === undefined ? {} : { slug }) },
      select: { id: true, type: true },
      orderBy: { id: "asc" },
    });
    return rows.map(({ id, type }) => ({ id, type }));
  }

  async findLatest(input: { projectId: string }): Promise<Experiment | null> {
    const row = await this.database.experiment.findFirst({
      where: { projectId: input.projectId, archivedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return row ? mapExperiment(row) : null;
  }

  async findForWorkflow(input: {
    projectId: string;
    workflowId: string;
  }): Promise<Experiment | null> {
    const row = await this.database.experiment.findFirst({
      where: {
        ...input,
        type: "EVALUATIONS_V3",
        archivedAt: null,
      },
    });
    return row ? mapExperiment(row) : null;
  }

  async findIdBySlug(input: {
    projectId: string;
    slug: string;
  }): Promise<{ id: string; slug: string } | null> {
    return this.database.experiment.findFirst({
      where: { ...input, archivedAt: null },
      select: { id: true, slug: true },
    });
  }

  async findBySlugOrId(input: { projectId: string; slugOrId: string }): Promise<Experiment> {
    const bySlug = await this.database.experiment.findFirst({
      where: { projectId: input.projectId, slug: input.slugOrId, archivedAt: null },
    });
    if (bySlug) {
      return mapExperiment(bySlug);
    }

    const byId = await this.database.experiment.findFirst({
      where: { projectId: input.projectId, id: input.slugOrId, archivedAt: null },
    });
    if (byId) {
      return mapExperiment(byId);
    }

    throw new ExperimentNotFoundError(input.slugOrId);
  }

  async touch(input: { projectId: string; id: string }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "Experiment"
         SET "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "projectId" = ${input.projectId}
         AND "archivedAt" IS NULL
    `;
  }

  async findRowState(input: { projectId: string; id: string }): Promise<ExperimentRowState | null> {
    const row = await this.database.experiment.findUnique({
      where: { id: input.id, projectId: input.projectId },
      select: { slug: true, workflowId: true, archivedAt: true },
    });
    return row
      ? {
          slug: row.slug,
          workflowId: row.workflowId,
          archived: row.archivedAt !== null,
        }
      : null;
  }

  async findSlugsByPrefix(input: {
    projectId: string;
    slugPrefix: string;
    excludeId?: string;
  }): Promise<string[]> {
    const rows = await this.database.experiment.findMany({
      where: {
        projectId: input.projectId,
        slug: { startsWith: input.slugPrefix },
        ...(input.excludeId ? { id: { not: input.excludeId } } : {}),
      },
      select: { slug: true },
    });
    return rows.map((row) => row.slug);
  }

  async findDraftNames(input: { projectId: string }): Promise<{ name: string | null }[]> {
    return this.database.experiment.findMany({
      where: {
        projectId: input.projectId,
        archivedAt: null,
        name: { startsWith: "Draft" },
      },
      select: { name: true },
    });
  }

  async findAllSlugs(input: { projectId: string }): Promise<string[]> {
    const rows = await this.database.experiment.findMany({
      where: { projectId: input.projectId },
      select: { slug: true },
    });
    return rows.map((row) => row.slug);
  }

  async saveActive(input: SaveExperimentInput & { slug: string }): Promise<Experiment> {
    const row = await this.database.$transaction(async (transaction) => {
      const existing = await transaction.experiment.findUnique({
        where: { id: input.id, projectId: input.projectId },
        select: { archivedAt: true },
      });
      if (existing?.archivedAt) {
        throw new ArchivedExperimentWriteError(input.id);
      }

      const workbenchState =
        input.workbenchState === null
          ? Prisma.JsonNull
          : (input.workbenchState as Prisma.InputJsonValue);
      return transaction.experiment.upsert({
        where: { id: input.id, projectId: input.projectId },
        create: {
          id: input.id,
          projectId: input.projectId,
          name: input.name,
          type: input.type,
          slug: input.slug,
          workflowId: input.workflowId ?? null,
          workbenchState,
        },
        update: {
          name: input.name,
          type: input.type,
          slug: input.slug,
          workflowId: input.workflowId ?? null,
          workbenchState,
        },
      });
    });
    return mapExperiment(row);
  }

  async updateWorkbenchState(input: {
    projectId: string;
    id: string;
    workbenchState: SaveExperimentInput["workbenchState"];
  }): Promise<{ version: number }> {
    const updated = await this.database.experiment.update({
      where: { id: input.id, projectId: input.projectId },
      data: {
        workbenchState:
          input.workbenchState === null
            ? Prisma.JsonNull
            : (input.workbenchState as Prisma.InputJsonValue),
        // The counter moves so a client holding the old version knows it is behind.
        workbenchVersion: { increment: 1 },
      },
      select: { workbenchVersion: true },
    });
    return { version: updated.workbenchVersion };
  }

  async archiveActive(input: {
    projectId: string;
    id: string;
    archivedSlug: string;
    archivedAt: Instant;
  }): Promise<boolean> {
    const result = await this.database.experiment.updateMany({
      where: {
        id: input.id,
        projectId: input.projectId,
        archivedAt: null,
      },
      data: {
        archivedAt: toDate(input.archivedAt),
        slug: input.archivedSlug,
      },
    });
    return result.count === 1;
  }

  async findWorkbenchState(input: {
    projectId: string;
    id?: string;
    slug?: string;
  }): Promise<WorkbenchStateView> {
    if (!input.id && !input.slug) throw new ExperimentNotFoundError("");
    const row = await this.database.experiment.findFirst({
      where: {
        projectId: input.projectId,
        archivedAt: null,
        ...(input.id ? { id: input.id } : {}),
        ...(input.slug ? { slug: input.slug } : {}),
      },
      select: {
        id: true,
        slug: true,
        name: true,
        type: true,
        workbenchState: true,
        workbenchVersion: true,
        updatedAt: true,
      },
    });
    if (!row) throw new ExperimentNotFoundError(input.id ?? input.slug ?? "");
    if (!isEvaluationsWorkbench(row)) throw new ExperimentTypeMismatchError();
    const author = await this.database.experimentVersion.findFirst({
      where: {
        projectId: input.projectId,
        experimentId: row.id,
        counterVersion: row.workbenchVersion,
      },
      select: { authorLabel: true, runId: true },
      orderBy: { counterVersion: "desc" },
    });
    return {
      experimentId: row.id,
      slug: row.slug,
      name: row.name,
      state: workbenchStateWithoutHttpCredentials(
        row.workbenchState,
      ) as WorkbenchStateView["state"],
      version: row.workbenchVersion,
      updatedAt: row.updatedAt,
      ...(author ? { actorLabel: author.authorLabel as "user" | "langy" | "api" } : {}),
      ...(author?.runId ? { runId: author.runId } : {}),
    };
  }

  async resolveWorkbenchSaveTarget(input: {
    projectId: string;
    id?: string;
    slug?: string;
  }): Promise<{ kind: "create"; id?: string } | { kind: "update"; state: WorkbenchStateView }> {
    if (input.id) {
      const row = await this.database.experiment.findFirst({
        where: { projectId: input.projectId, id: input.id },
        select: { archivedAt: true },
      });
      if (!row) {
        return { kind: "create", id: input.id };
      }
      if (row.archivedAt) {
        throw new ExperimentNotFoundError(input.id);
      }

      return {
        kind: "update",
        state: await this.findWorkbenchState({ projectId: input.projectId, id: input.id }),
      };
    }

    if (input.slug) {
      return {
        kind: "update",
        state: await this.findWorkbenchState({ projectId: input.projectId, slug: input.slug }),
      };
    }

    return { kind: "create" };
  }

  async writeWorkbenchState(input: {
    projectId: string;
    id: string;
    name: string;
    state: unknown;
    snapshot: unknown;
    expectedVersion?: number;
    actor: WorkbenchActor;
    commitMessage?: string;
  }): Promise<WorkbenchWriteResult> {
    return this.database.$transaction(async (transaction) => {
      const row = await transaction.experiment.findFirst({
        where: { id: input.id, projectId: input.projectId, archivedAt: null },
        select: { id: true, slug: true, type: true, workbenchVersion: true },
      });
      if (!row) throw new ExperimentNotFoundError(input.id);
      if (!isEvaluationsWorkbench(row)) throw new ExperimentTypeMismatchError();
      if (input.expectedVersion !== undefined && input.expectedVersion !== row.workbenchVersion) {
        return this.staleWorkbenchWrite(transaction, input.projectId, row.id);
      }
      const nextVersion = row.workbenchVersion + 1;
      /** SQL, so the version fence sits on the row: `updateMany` re-checks only the id. */
      const updated = await transaction.$executeRaw`
        UPDATE "Experiment"
           SET "name" = ${input.name},
               "workbenchState" = ${JSON.stringify(input.state)}::jsonb,
               "workbenchVersion" = ${nextVersion},
               "updatedAt" = (now() AT TIME ZONE 'UTC')
         WHERE "id" = ${row.id}
           AND "projectId" = ${input.projectId}
           AND "archivedAt" IS NULL
           AND "workbenchVersion" = ${row.workbenchVersion}
      `;
      if (updated === 0) {
        return this.staleWorkbenchWrite(transaction, input.projectId, row.id);
      }
      const rolling = await transaction.experimentVersion.findFirst({
        where: { projectId: input.projectId, experimentId: row.id, autoSaved: true },
        select: { id: true },
        orderBy: { counterVersion: "desc" },
      });
      await this.recordWorkbenchVersion({
        transaction,
        input,
        experimentId: row.id,
        nextVersion,
        rollingId: rolling?.id,
      });
      return { kind: "saved" as const, experimentId: row.id, slug: row.slug, version: nextVersion };
    });
  }

  /** Rolls the auto-saved version forward, or writes a new version row beside it. */
  private async recordWorkbenchVersion({
    transaction,
    input,
    experimentId,
    nextVersion,
    rollingId,
  }: {
    transaction: Prisma.TransactionClient;
    input: {
      projectId: string;
      snapshot: unknown;
      actor: WorkbenchActor;
      commitMessage?: string;
    };
    experimentId: string;
    nextVersion: number;
    rollingId: string | undefined;
  }): Promise<void> {
    const autoSaved = input.actor.label === "user" && !input.commitMessage;
    if (autoSaved && rollingId) {
      await transaction.experimentVersion.update({
        where: { id: rollingId, projectId: input.projectId },
        data: {
          version: nextVersion,
          counterVersion: nextVersion,
          state: input.snapshot as Prisma.InputJsonValue,
          authorId: input.actor.userId ?? null,
          authorLabel: input.actor.label,
          runId: input.actor.runId ?? null,
          commitMessage: null,
          schemaVersion: "1",
        },
      });
      return;
    }
    if (rollingId) {
      await transaction.experimentVersion.update({
        where: { id: rollingId, projectId: input.projectId },
        data: { version: nextVersion },
      });
    }
    const highest = await transaction.experimentVersion.findFirst({
      where: { projectId: input.projectId, experimentId, autoSaved: false },
      select: { version: true },
      orderBy: { version: "desc" },
    });
    await transaction.experimentVersion.create({
      data: {
        projectId: input.projectId,
        experimentId,
        version: autoSaved ? nextVersion : (highest?.version ?? 0) + 1,
        counterVersion: nextVersion,
        autoSaved,
        commitMessage: input.commitMessage ?? null,
        authorId: input.actor.userId ?? null,
        authorLabel: input.actor.label,
        runId: input.actor.runId ?? null,
        state: input.snapshot as Prisma.InputJsonValue,
        schemaVersion: "1",
      },
    });
  }

  async createWorkbenchState(input: {
    projectId: string;
    id: string;
    slug: string;
    name: string;
    state: unknown;
    snapshot: unknown;
    actor: WorkbenchActor;
    commitMessage?: string;
  }): Promise<{ id: string; slug: string }> {
    await this.database.$transaction(async (transaction) => {
      await transaction.experiment.create({
        data: {
          id: input.id,
          projectId: input.projectId,
          slug: input.slug,
          name: input.name,
          type: "EVALUATIONS_V3",
          workbenchState: input.state as Prisma.InputJsonValue,
          workbenchVersion: 1,
        },
      });
      await transaction.experimentVersion.create({
        data: {
          projectId: input.projectId,
          experimentId: input.id,
          version: 1,
          counterVersion: 1,
          autoSaved: false,
          commitMessage: input.commitMessage ?? null,
          authorId: input.actor.userId ?? null,
          authorLabel: input.actor.label,
          runId: input.actor.runId ?? null,
          state: input.snapshot as Prisma.InputJsonValue,
          schemaVersion: "1",
        },
      });
    });
    return { id: input.id, slug: input.slug };
  }

  async findWorkbenchVersions(input: {
    projectId: string;
    experimentId: string;
    take: number;
    beforeCounterVersion?: number;
  }): Promise<WorkbenchVersionSummary[]> {
    return this.database.experimentVersion.findMany({
      where: {
        projectId: input.projectId,
        experimentId: input.experimentId,
        ...(input.beforeCounterVersion === undefined
          ? {}
          : { counterVersion: { lt: input.beforeCounterVersion } }),
      },
      select: {
        version: true,
        counterVersion: true,
        autoSaved: true,
        commitMessage: true,
        authorId: true,
        authorLabel: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { counterVersion: "desc" },
      take: input.take,
    });
  }

  async hasWorkbenchVersionOfRun(input: {
    projectId: string;
    experimentId: string;
    runId: string;
  }): Promise<boolean> {
    const found = await this.database.experimentVersion.findFirst({
      where: { projectId: input.projectId, experimentId: input.experimentId, runId: input.runId },
      select: { id: true },
    });
    return found !== null;
  }

  async findWorkbenchVersion(input: {
    projectId: string;
    experimentId: string;
    version: number;
  }): Promise<{ autoSaved: boolean; state: unknown }> {
    const found = await this.database.experimentVersion.findFirst({
      where: input,
      select: { autoSaved: true, state: true },
    });
    if (!found) {
      throw new ExperimentVersionNotFoundError({
        experimentId: input.experimentId,
        version: input.version,
      });
    }
    return found;
  }

  private async staleWorkbenchWrite(
    transaction: Prisma.TransactionClient,
    projectId: string,
    experimentId: string,
  ) {
    const row = await transaction.experiment.findFirst({
      where: { id: experimentId, projectId, archivedAt: null },
      select: { workbenchVersion: true },
    });
    if (!row) throw new ExperimentNotFoundError(experimentId);
    const author = await transaction.experimentVersion.findFirst({
      where: { projectId, experimentId, counterVersion: row.workbenchVersion },
      select: { authorLabel: true, runId: true },
      orderBy: { counterVersion: "desc" },
    });
    return {
      kind: "stale" as const,
      currentVersion: row.workbenchVersion,
      ...(author ? { actorLabel: author.authorLabel } : {}),
      ...(author?.runId ? { runId: author.runId } : {}),
    };
  }
}
