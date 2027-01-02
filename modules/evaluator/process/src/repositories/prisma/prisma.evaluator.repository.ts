import {
  EvaluatorIdTakenError,
  EvaluatorNotFoundError,
  EvaluatorVersionNotFoundError,
  EvaluatorWorkflowAlreadyAssignedError,
  EvaluatorWorkflowChangedError,
  evaluatorConfigSchema,
  evaluatorGuardrailsLockKey,
  evaluatorSchema,
  evaluatorTypeSchema,
  evaluatorVersionAuthorKindSchema,
  projectGuardrailsLockKey,
  parseStoredEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorCopy,
  type EvaluatorEngine,
  type EvaluatorModelCount,
  type EvaluatorModelUse,
  type EvaluatorPromptConditions,
  type EvaluatorPromptConditionsQuery,
  type EvaluatorWriteAuthor,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import {
  holdAdvisoryLocks,
  PrismaRepository,
  type PrismaRepositoryTransactionClient,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import { isRecordNotFoundError, uniqueConstraintTargets } from "@langwatch/prisma-client/errors";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, nowInstant, toDate, type Instant } from "@langwatch/time";
import { z } from "zod";

import { compareEvaluatorsForList } from "../../rules/evaluator-list-order.rules.ts";
import {
  countEvaluatorsByModel,
  findEvaluatorModelUses,
  type EvaluatorVersionRow,
} from "../../rules/evaluator-model-count.rules.ts";
import {
  type EvaluatorPromptVersionRow,
  findEvaluatorPromptConditions,
} from "../../rules/evaluator-prompt-conditions.rules.ts";
import { generateEvaluatorSlug } from "../../rules/evaluator-slug.rules.ts";
import { evaluatorVersionChanged, readDiffers } from "../../rules/evaluator-version.rules.ts";
import {
  EvaluatorReadStaleError,
  type AppendEngineMoveInput,
  type EngineMoveLeftLabel,
  type EngineMoveWrite,
  type EvaluatorIdsInput,
  type EvaluatorLabelRecord,
  type EvaluatorRepository,
  type EvaluatorVersionLookup,
  type EvaluatorVersionRecord,
  type HeldEvaluatorWrites,
  type PersistEvaluatorInput,
  type UpdatePersistedEvaluatorInput,
  type WorkflowPinPage,
} from "../evaluator.repository.ts";

/** The copy lineage names the project a replica sits in, all the way up. */
const evaluatorCopySelect = {
  id: true,
  name: true,
  projectId: true,
  project: {
    select: {
      name: true,
      team: { select: { name: true, organization: { select: { name: true } } } },
    },
  },
} as const;

type EvaluatorRow = {
  id: string;
  projectId: string;
  name: string;
  slug: string | null;
  type: unknown;
  config: unknown;
  engine?: unknown;
  workflowId: string | null;
  workflowVersionId?: string | null;
  copiedFromEvaluatorId: string | null;
  templateId?: string | null;
  templateVersion?: number | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdById?: string | null;
  updatedById?: string | null;
  _count?: { copiedEvaluators: number };
};

function mapRow(row: EvaluatorRow): Evaluator {
  const config = row.config === null ? null : evaluatorConfigSchema.parse(row.config);

  return evaluatorSchema.parse({
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    slug: row.slug,
    type: row.type,
    config,
    engine: parseStoredEvaluatorEngine(row.engine),
    workflowId: row.workflowId,
    workflowVersionId: row.workflowVersionId ?? null,
    copiedFromEvaluatorId: row.copiedFromEvaluatorId,
    templateId: row.templateId ?? null,
    templateVersion: row.templateVersion ?? null,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdById: row.createdById ?? null,
    updatedById: row.updatedById ?? null,
    ...(row._count
      ? {
          copyCount: row._count.copiedEvaluators,
          _count: { copiedEvaluators: row._count.copiedEvaluators },
        }
      : {}),
  });
}

const prismaJsonInputSchema = z.custom<Prisma.InputJsonValue>((value) => value !== null);

function jsonInput(value: EvaluatorConfig): Prisma.InputJsonValue {
  return prismaJsonInputSchema.parse(z.json().parse(value));
}

/** The engine a version snapshots from its evaluator row; an unreadable one is not copied. */
function engineSnapshot(engine: unknown): { engine?: Prisma.InputJsonValue } {
  const parsed = parseStoredEvaluatorEngine(engine);
  return parsed ? { engine: prismaJsonInputSchema.parse(parsed) } : {};
}

function engineInput(engine: EvaluatorEngine): Prisma.InputJsonValue {
  return prismaJsonInputSchema.parse(engine);
}

const VERSION_MODELS = ["Evaluator", "EvaluatorVersion", "EvaluatorVersionLabel"] as const;
/** Evaluators whose versions one staff read of prompts loads at once. */
const EVALUATORS_PER_PROMPT_READ = 100;
type EvaluatorModelRow = { id: string; projectId: string; type: string; config: unknown };
/** The evaluator delegates, plus the raw read the staff count makes across projects. */
type PrismaEvaluatorDatabase = Pick<
  PrismaClient,
  "evaluator" | "evaluatorVersion" | "evaluatorVersionLabel" | "$transaction" | "$queryRaw"
>;
type VersionTransaction = PrismaRepositoryTransactionClient<typeof VERSION_MODELS>;
/** A version write's transaction, which locks rows with raw SQL. */
type VersionWriteTransaction = VersionTransaction &
  Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

type VersionRow = {
  id: string;
  evaluatorId: string;
  projectId: string;
  version: number;
  name: string;
  type: string;
  config: unknown;
  engine: unknown;
  workflowId: string | null;
  workflowVersionId?: string | null;
  commitMessage: string | null;
  authorId: string | null;
  authorKind: string | null;
  createdAt: Date;
};

function mapVersionRow(row: VersionRow): EvaluatorVersionRecord {
  return {
    ...row,
    type: evaluatorTypeSchema.parse(row.type),
    config: evaluatorConfigSchema.safeParse(row.config).data ?? {},
    engine: parseStoredEvaluatorEngine(row.engine),
    workflowVersionId: row.workflowVersionId ?? null,
    authorKind: evaluatorVersionAuthorKindSchema.safeParse(row.authorKind).data ?? null,
    createdAt: fromDate(row.createdAt),
  };
}

/** Two writers raced for the same next number; the loser writes again with the next one. */
const VERSION_WRITE_ATTEMPTS = 3;

function isVersionRace(error: unknown): boolean {
  const targets = uniqueConstraintTargets(error);
  return (
    targets.includes("version") || targets.includes("EvaluatorVersion_evaluatorId_version_key")
  );
}

/** The row a create writes, from the input and the slug this attempt tries. */
function createDataOf({
  input,
  slug,
  createdById,
}: {
  input: PersistEvaluatorInput;
  slug: string;
  createdById: string | null;
}): Prisma.EvaluatorUncheckedCreateInput {
  return {
    id: input.id,
    projectId: input.projectId,
    name: input.name,
    slug,
    type: input.type,
    config: jsonInput(input.config),
    ...(input.engine ? { engine: engineInput(input.engine) } : {}),
    ...(input.workflowId !== void 0 ? { workflowId: input.workflowId } : {}),
    ...(input.workflowVersionId ? { workflowVersionId: input.workflowVersionId } : {}),
    ...(input.copiedFromEvaluatorId !== void 0
      ? { copiedFromEvaluatorId: input.copiedFromEvaluatorId }
      : {}),
    ...(input.template
      ? { templateId: input.template.id, templateVersion: input.template.version }
      : {}),
    createdById,
    updatedById: createdById,
  };
}

/**
 * The database of the writes a hold makes: they go on its transaction, each behind a savepoint,
 * so a version number another writer took first leaves the transaction open for a second try.
 */
function heldDatabase(transaction: Prisma.TransactionClient): PrismaEvaluatorDatabase {
  const unscoped = skipTenantCheck({
    // A savepoint reads no table.
    SKIP_TENANT_CHECK: true,
  });
  const $transaction = async <Result>(
    write: (client: Prisma.TransactionClient) => Promise<Result>,
  ): Promise<Result> => {
    await transaction.$executeRaw`SAVEPOINT held_write ${unscoped}`;
    try {
      return await write(transaction);
    } catch (error) {
      await transaction.$executeRaw`ROLLBACK TO SAVEPOINT held_write ${unscoped}`;
      throw error;
    }
  };
  return {
    evaluator: transaction.evaluator,
    evaluatorVersion: transaction.evaluatorVersion,
    evaluatorVersionLabel: transaction.evaluatorVersionLabel,
    $queryRaw: transaction.$queryRaw.bind(transaction),
    $transaction,
  } as PrismaEvaluatorDatabase;
}

export class PrismaEvaluatorRepository
  extends PrismaRepository.transactionalFor(
    "Evaluator",
    "EvaluatorVersion",
    "EvaluatorVersionLabel",
  )
  implements EvaluatorRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no `$queryRaw`.
  static create({ prisma }: { prisma: PrismaEvaluatorDatabase }): PrismaEvaluatorRepository {
    return new PrismaEvaluatorRepository(prisma);
  }

  private constructor(private readonly database: PrismaEvaluatorDatabase) {
    super(database);
  }

  async holdGuardrails<Result>({
    evaluators,
    write,
  }: {
    evaluators: readonly Pick<Evaluator, "id" | "projectId">[];
    write: (held: HeldEvaluatorWrites) => Promise<Result>;
  }): Promise<Result> {
    // In one order, so two holds of the same evaluators never wait for each other.
    const projects = [...new Set(evaluators.map(projectGuardrailsLockKey))].toSorted();
    const keys = evaluators.map(({ id, projectId }) =>
      evaluatorGuardrailsLockKey({ projectId, evaluatorId: id }),
    );
    const own = [...new Set(keys)].toSorted();
    return holdAdvisoryLocks({
      database: this.database,
      locks: [...projects.map((key) => ({ key, isShared: true })), ...own.map((key) => ({ key }))],
      work: (transaction: Prisma.TransactionClient) =>
        write(new PrismaEvaluatorRepository(heldDatabase(transaction))),
    });
  }

  async findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined> {
    const row = await this.prisma.evaluator.findFirst({
      where: { id: input.id, projectId: input.projectId, archivedAt: null },
    });

    return row ? mapRow(row) : void 0;
  }

  async findByIdAcrossProjects(id: string): Promise<Evaluator | undefined> {
    const row = await this.prisma.evaluator.findFirst({ where: { id, archivedAt: null } });

    return row ? mapRow(row) : void 0;
  }

  async findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined> {
    const row = await this.prisma.evaluator.findFirst({
      where: { slug: input.slug, projectId: input.projectId, archivedAt: null },
    });

    return row ? mapRow(row) : void 0;
  }

  async findByWorkflow(input: {
    workflowId: string;
    projectId: string;
  }): Promise<Evaluator | undefined> {
    const row = await this.prisma.evaluator.findFirst({
      where: { workflowId: input.workflowId, projectId: input.projectId, archivedAt: null },
    });

    return row ? mapRow(row) : void 0;
  }

  async findByIdOrSlug(input: {
    idOrSlug: string;
    projectId: string;
  }): Promise<Evaluator | undefined> {
    const row = await this.prisma.evaluator.findFirst({
      where: {
        projectId: input.projectId,
        OR: [{ slug: input.idOrSlug }, { id: input.idOrSlug }],
        archivedAt: null,
      },
    });

    return row ? mapRow(row) : void 0;
  }

  async countActiveByProjects(input: {
    projectIds: string[];
    excludingSlugs?: readonly string[];
  }): Promise<number> {
    if (input.projectIds.length === 0) return 0;
    const excluded = input.excludingSlugs ?? [];
    return this.prisma.evaluator.count({
      where: {
        projectId: { in: input.projectIds },
        archivedAt: null,
        // NOT IN alone would drop the evaluators with no slug.
        ...(excluded.length > 0
          ? { OR: [{ slug: null }, { slug: { notIn: [...excluded] } }] }
          : {}),
      },
    });
  }

  async findAll(input: { projectId: string }): Promise<Evaluator[]> {
    const rows = await this.prisma.evaluator.findMany({
      where: { projectId: input.projectId, archivedAt: null },
    });

    const copyCounts = await this.prisma.evaluator.groupBy({
      by: ["copiedFromEvaluatorId"],
      where: {
        copiedFromEvaluatorId: { in: rows.map((row) => row.id) },
        archivedAt: null,
      },
      _count: { _all: true },
    });
    const countsByEvaluatorId = new Map<string, number>();
    for (const count of copyCounts) {
      if (count.copiedFromEvaluatorId !== null) {
        countsByEvaluatorId.set(count.copiedFromEvaluatorId, count._count._all);
      }
    }

    return rows
      .map((row) =>
        mapRow({
          ...row,
          _count: { copiedEvaluators: countsByEvaluatorId.get(row.id) ?? 0 },
        }),
      )
      .toSorted(compareEvaluatorsForList);
  }

  async countByModel({ models }: { models: readonly string[] }): Promise<EvaluatorModelCount[]> {
    if (models.length === 0) return [];
    const rows = await this.database.$queryRaw<EvaluatorModelRow[]>`
      SELECT * FROM (
        SELECT "id", "projectId", "type", "config" FROM "Evaluator" WHERE "archivedAt" IS NULL
        UNION ALL
        SELECT e."id", e."projectId", v."type", v."config"
        FROM "EvaluatorVersionLabel" l
        JOIN "EvaluatorVersion" v ON v."id" = l."versionId"
        JOIN "Evaluator" e ON e."id" = l."evaluatorId" AND e."archivedAt" IS NULL
      ) saved
      WHERE ARRAY[
        "config"->'settings'->>'model', "config"->'settings'->>'embeddings_model',
        "config"->>'model', "config"->>'embeddings_model'
      ] && ${[...models]}::text[]
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return countEvaluatorsByModel({ rows, models });
  }

  async findModelUses({ models }: { models: readonly string[] }): Promise<EvaluatorModelUse[]> {
    if (models.length === 0) return [];
    const rows = await this.database.$queryRaw<EvaluatorVersionRow[]>`
      WITH saved AS (
        SELECT "id", "projectId", NULL::text AS "label", "type", "config" FROM "Evaluator"
        UNION ALL
        SELECT e."id", e."projectId", l."label", v."type", v."config"
        FROM "EvaluatorVersionLabel" l
        JOIN "EvaluatorVersion" v ON v."id" = l."versionId"
        JOIN "Evaluator" e ON e."id" = l."evaluatorId" AND e."archivedAt" IS NULL
      )
      SELECT * FROM saved
      WHERE "id" IN (
        SELECT "id" FROM saved
        WHERE ARRAY[
          "config"->'settings'->>'model', "config"->'settings'->>'embeddings_model',
          "config"->>'model', "config"->>'embeddings_model'
        ] && ${[...models]}::text[]
      )
      ${skipTenantCheck({
        // Staff read which projects run a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return findEvaluatorModelUses({ rows, models });
  }

  /** Walks the evaluators a batch at a time and keeps only the counts of each batch's versions. */
  async findPromptConditions({
    afterEvaluatorId = "",
    limit = Number.POSITIVE_INFINITY,
  }: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]> {
    const found: EvaluatorPromptConditions[] = [];
    let after = afterEvaluatorId;
    while (found.length < limit) {
      const batch = await this.database.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Evaluator" WHERE "id" > ${after}
        ORDER BY "id" LIMIT ${EVALUATORS_PER_PROMPT_READ}
        ${skipTenantCheck({
          // Staff read which saved judges hold a condition in their prompt (ADR-202)
          SKIP_TENANT_CHECK: true,
        })}
      `;
      const last = batch.at(-1);
      if (!last) break;
      const rows = await this.#promptVersionRows(batch.map(({ id }) => id));
      found.push(...findEvaluatorPromptConditions({ rows }));
      after = last.id;
    }
    return found.slice(0, limit);
  }

  /** The versions of these evaluators that hold a tag, in the order of their evaluators' ids. */
  async #promptVersionRows(ids: string[]): Promise<EvaluatorPromptVersionRow[]> {
    const rows = await this.database.$queryRaw<EvaluatorPromptVersionRow[]>`
      SELECT e."id", e."projectId", e."archivedAt" IS NOT NULL AS "isArchived",
        TRUE AS "isLatest", e."type", e."config", e."engine"
      FROM "Evaluator" e
      WHERE e."id" = ANY(${ids}) AND POSITION('{%' IN e."config"::text) > 0
      UNION ALL
      SELECT e."id", e."projectId", e."archivedAt" IS NOT NULL, FALSE,
        v."type", v."config", v."engine"
      FROM "EvaluatorVersion" v
      JOIN "Evaluator" e ON e."id" = v."evaluatorId"
      WHERE v."evaluatorId" = ANY(${ids}) AND POSITION('{%' IN v."config"::text) > 0
        AND EXISTS (
          SELECT 1 FROM "EvaluatorVersion" later
          WHERE later."evaluatorId" = v."evaluatorId" AND later."version" > v."version"
        )
      ${skipTenantCheck({
        // Staff read which saved judges hold a condition in their prompt (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    const place = new Map(ids.map((id, index) => [id, index]));
    return rows.toSorted((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
  }

  async findPinnedWorkflowVersionIds(): Promise<string[]> {
    const rows = await this.database.$queryRaw<{ workflowVersionId: string }[]>`
      SELECT "workflowVersionId" FROM "Evaluator"
      WHERE "archivedAt" IS NULL AND "workflowVersionId" IS NOT NULL
      UNION
      SELECT v."workflowVersionId"
      FROM "EvaluatorVersionLabel" l
      JOIN "EvaluatorVersion" v ON v."id" = l."versionId"
      JOIN "Evaluator" e ON e."id" = l."evaluatorId" AND e."archivedAt" IS NULL
      WHERE v."workflowVersionId" IS NOT NULL
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return rows.map((row) => row.workflowVersionId);
  }

  async findCopies(input: { evaluatorId: string }): Promise<EvaluatorCopy[]> {
    const rows = await this.prisma.evaluator.findMany({
      where: { copiedFromEvaluatorId: input.evaluatorId, archivedAt: null },
      select: evaluatorCopySelect,
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      projectId: row.projectId,
      fullPath: `${row.project.team.organization.name} / ${row.project.team.name} / ${row.project.name}`,
    }));
  }

  /**
   * The slug is unique inside a project, so a collision is retried with a
   * freshly derived one rather than refused: two evaluators may share a name.
   */
  async create(input: PersistEvaluatorInput): Promise<Evaluator> {
    let requestedSlug = input.slug ?? generateEvaluatorSlug(input.name);

    const createdById = input.author?.authorId ?? null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const slug = requestedSlug;
        const row = await this.transaction(async (transaction) => {
          const created = await transaction.evaluator.create({
            data: createDataOf({ input, slug, createdById }),
          });
          await this.#appendVersion({
            transaction,
            evaluator: created,
            author: input.author,
            commitMessage: void 0,
          });
          return created;
        });

        return mapRow(row);
      } catch (error) {
        if (isIdCollision(error)) throw new EvaluatorIdTakenError(input.id);
        if (!isSlugCollision(error)) throw error;

        requestedSlug = generateEvaluatorSlug(input.name);
      }
    }

    throw new Error("Could not allocate a unique evaluator slug");
  }

  async update(input: UpdatePersistedEvaluatorInput): Promise<Evaluator> {
    const data: Prisma.EvaluatorUncheckedUpdateInput = {
      ...(input.data.name !== void 0 ? { name: input.data.name } : {}),
      ...(input.data.type !== void 0 ? { type: input.data.type } : {}),
      ...(input.data.workflowId !== void 0 ? { workflowId: input.data.workflowId } : {}),
      ...(input.workflowVersionId !== void 0 ? { workflowVersionId: input.workflowVersionId } : {}),
      ...(input.data.config !== void 0 ? { config: jsonInput(input.data.config) } : {}),
      ...(input.engine === null ? { engine: Prisma.DbNull } : {}),
      ...(input.engine ? { engine: engineInput(input.engine) } : {}),
    };
    const { row, version } = await this.#writeWithVersion({
      projectId: input.projectId,
      id: input.id,
      author: input.author,
      commitMessage: input.commitMessage,
      onWorkflowId: input.onWorkflowId,
      onRead: input.onRead,
      restore: input.isRestore ? { workflowId: input.data.workflowId ?? null } : undefined,
      data,
    });

    return { ...mapRow(row), version };
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    const row = await this.prisma.evaluator.update({
      where: { id: input.id, projectId: input.projectId },
      data: { archivedAt: toDate(nowInstant()) },
    });

    return mapRow(row);
  }

  async updateNameAndConfig(input: {
    id: string;
    projectId: string;
    name: string;
    type: string;
    config: EvaluatorConfig;
    engine?: EvaluatorEngine | null;
    commitMessage?: string;
    onRead?: UpdatePersistedEvaluatorInput["onRead"];
  }): Promise<void> {
    await this.#writeWithVersion({
      projectId: input.projectId,
      id: input.id,
      author: void 0,
      commitMessage: input.commitMessage,
      onRead: input.onRead,
      data: {
        name: input.name,
        type: input.type,
        config: jsonInput(input.config),
        ...(input.engine === null ? { engine: Prisma.DbNull } : {}),
        ...(input.engine ? { engine: engineInput(input.engine) } : {}),
      },
    });
  }

  async findVersions(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<EvaluatorVersionRecord[]> {
    const rows = await this.prisma.evaluatorVersion.findMany({
      where: { projectId: input.projectId, evaluatorId: input.evaluatorId },
      orderBy: { version: "desc" },
    });
    return rows.map(mapVersionRow);
  }

  async findIdsHoldingTypes({
    projectId,
    ids,
    evaluatorTypes,
  }: EvaluatorIdsInput & { evaluatorTypes: readonly string[] }): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.evaluatorVersion.findMany({
      where: {
        projectId,
        evaluatorId: { in: ids },
        OR: evaluatorTypes.map((equals) => ({ config: { path: ["evaluatorType"], equals } })),
      },
      distinct: ["evaluatorId"],
      select: { evaluatorId: true },
    });
    return rows.map(({ evaluatorId }) => evaluatorId);
  }

  async findVersion(input: EvaluatorVersionLookup): Promise<EvaluatorVersionRecord | undefined> {
    const row = await this.prisma.evaluatorVersion.findFirst({
      where: {
        projectId: input.projectId,
        evaluatorId: input.evaluatorId,
        ...(input.version !== void 0 ? { version: input.version } : {}),
        ...(input.versionId !== void 0 ? { id: input.versionId } : {}),
      },
      orderBy: { version: "desc" },
    });
    return row ? mapVersionRow(row) : void 0;
  }

  async latestVersionNumbers(input: EvaluatorIdsInput): Promise<Map<string, number>> {
    if (input.ids.length === 0) return new Map();
    const rows = await this.prisma.evaluatorVersion.groupBy({
      by: ["evaluatorId"],
      where: { projectId: input.projectId, evaluatorId: { in: input.ids } },
      _max: { version: true },
    });
    return new Map(
      rows.flatMap((row) =>
        row._max.version ? [[row.evaluatorId, row._max.version] as const] : [],
      ),
    );
  }

  async findLabels(input: EvaluatorIdsInput): Promise<EvaluatorLabelRecord[]> {
    if (input.ids.length === 0) return [];
    const labels = await this.prisma.evaluatorVersionLabel.findMany({
      where: { projectId: input.projectId, evaluatorId: { in: input.ids } },
      orderBy: { label: "asc" },
    });
    const versions = await this.prisma.evaluatorVersion.findMany({
      where: { projectId: input.projectId, id: { in: labels.map((label) => label.versionId) } },
      select: { id: true, version: true },
    });
    const numbers = new Map(versions.map((version) => [version.id, version.version]));
    return labels.flatMap((label) => {
      const version = numbers.get(label.versionId);
      return version === void 0
        ? []
        : [
            {
              evaluatorId: label.evaluatorId,
              label: label.label,
              versionId: label.versionId,
              version,
              updatedAt: fromDate(label.updatedAt),
              updatedById: label.updatedById,
            },
          ];
    });
  }

  async assignLabel(input: {
    projectId: string;
    evaluatorId: string;
    label: string;
    versionId: string;
    actorId: string | null;
  }): Promise<EvaluatorLabelRecord> {
    return this.transaction(async (transaction) => {
      const version = await transaction.evaluatorVersion.findFirst({
        where: { projectId: input.projectId, evaluatorId: input.evaluatorId, id: input.versionId },
        select: { id: true, version: true },
      });
      if (!version) throw new EvaluatorVersionNotFoundError({ evaluatorId: input.evaluatorId });
      const row = await transaction.evaluatorVersionLabel.upsert({
        where: {
          evaluatorId_label: { evaluatorId: input.evaluatorId, label: input.label },
          projectId: input.projectId,
        },
        create: {
          id: generate("evaluatorversionlabel").toString(),
          projectId: input.projectId,
          evaluatorId: input.evaluatorId,
          label: input.label,
          versionId: version.id,
          createdById: input.actorId,
          updatedById: input.actorId,
        },
        update: { versionId: version.id, updatedById: input.actorId },
      });
      return {
        evaluatorId: row.evaluatorId,
        label: row.label,
        versionId: row.versionId,
        version: version.version,
        updatedAt: fromDate(row.updatedAt),
        updatedById: row.updatedById,
      };
    });
  }

  async removeLabel(input: {
    projectId: string;
    evaluatorId: string;
    label: string;
  }): Promise<boolean> {
    const removed = await this.prisma.evaluatorVersionLabel.deleteMany({
      where: { projectId: input.projectId, evaluatorId: input.evaluatorId, label: input.label },
    });
    return removed.count > 0;
  }

  async findUnversioned(input: { afterId: string | null; limit: number }): Promise<Evaluator[]> {
    // Licence-counted reads of Evaluator cross projects; the version check below is per project.
    const rows = await this.prisma.evaluator.findMany({
      where: { archivedAt: null, ...(input.afterId ? { id: { gt: input.afterId } } : {}) },
      orderBy: { id: "asc" },
      take: input.limit,
    });
    return rows.map(mapRow);
  }

  async findVersionsRunning(input: {
    projectId: string;
    workflowId: string;
    version: number;
  }): Promise<EvaluatorVersionRecord[]> {
    const rows = await this.prisma.evaluatorVersion.findMany({
      where: { projectId: input.projectId, workflowId: input.workflowId, version: input.version },
    });
    return rows.map(mapVersionRow);
  }

  async findWithWorkflowPins(input: {
    afterId: string | null;
    limit: number;
  }): Promise<WorkflowPinPage> {
    // Licence-counted reads of Evaluator cross projects; the version read names its projects.
    const rows = await this.prisma.evaluator.findMany({
      where: input.afterId ? { id: { gt: input.afterId } } : {},
      orderBy: { id: "asc" },
      take: input.limit,
    });
    if (rows.length === 0) return { evaluators: [], lastId: null };
    const pinnedByVersion = await this.prisma.evaluatorVersion.findMany({
      where: {
        projectId: { in: [...new Set(rows.map((row) => row.projectId))] },
        evaluatorId: { in: rows.map((row) => row.id) },
        workflowVersionId: { not: null },
      },
      select: { evaluatorId: true },
      distinct: ["evaluatorId"],
    });
    const versioned = new Set(pinnedByVersion.map((row) => row.evaluatorId));
    return {
      evaluators: rows
        .filter((row) => !!row.workflowVersionId || versioned.has(row.id))
        .map(mapRow),
      lastId: rows.at(-1)!.id,
    };
  }

  async clearWorkflowPins(input: {
    id: string;
    projectId: string;
    row: { workflowVersionId: string; updatedAt: Instant } | null;
    versions: { id: string; workflowVersionId: string }[];
  }): Promise<{ row: boolean; versions: number }> {
    return this.transaction(async (transaction) => {
      // updatedAt is written back as read: an unpin corrects history, it is not an edit.
      const row = input.row
        ? await transaction.evaluator.updateMany({
            where: {
              id: input.id,
              projectId: input.projectId,
              workflowVersionId: input.row.workflowVersionId,
              updatedAt: toDate(input.row.updatedAt),
            },
            data: { workflowVersionId: null, updatedAt: toDate(input.row.updatedAt) },
          })
        : { count: 0 };
      let versions = 0;
      for (const version of input.versions) {
        const cleared = await transaction.evaluatorVersion.updateMany({
          where: {
            id: version.id,
            projectId: input.projectId,
            evaluatorId: input.id,
            workflowVersionId: version.workflowVersionId,
          },
          data: { workflowVersionId: null },
        });
        versions += cleared.count;
      }
      return { row: row.count > 0, versions };
    });
  }

  async appendEngineMove(input: AppendEngineMoveInput): Promise<EngineMoveWrite> {
    for (let attempt = 1; attempt <= VERSION_WRITE_ATTEMPTS; attempt += 1) {
      try {
        return await this.transaction((transaction) =>
          this.#engineMoveOnce({ transaction, input }),
        );
      } catch (error) {
        if (isVersionRace(error)) continue;
        throw error;
      }
    }
    throw new Error(
      `Evaluator ${input.id} lost the version number race ${VERSION_WRITE_ATTEMPTS} times`,
    );
  }

  async #engineMoveOnce({
    transaction,
    input,
  }: {
    transaction: VersionTransaction;
    input: AppendEngineMoveInput;
  }): Promise<EngineMoveWrite> {
    const readAt = toDate(input.readUpdatedAt);
    const scope = { id: input.id, projectId: input.projectId };
    const before = await transaction.evaluator.findFirst({ where: { ...scope, archivedAt: null } });
    if (!before || before.updatedAt.getTime() !== readAt.getTime()) return { kind: "stale" };
    // updatedAt is written back as read: this takes the row lock and a move is no edit.
    const locked = await transaction.evaluator.updateMany({
      where: { ...scope, archivedAt: null, updatedAt: readAt },
      data: { updatedAt: readAt },
    });
    if (locked.count === 0) return { kind: "stale" };
    const latest = await transaction.evaluatorVersion.findFirst({
      where: { projectId: input.projectId, evaluatorId: input.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    // A move keeps updatedAt, so a pass that moved it first shows only as a newer version.
    if ((latest?.version ?? null) !== input.readLatestVersion) return { kind: "stale" };
    const current = await transaction.evaluator.findFirst({
      where: { ...scope, archivedAt: null },
    });
    if (!current || readDiffers({ row: mapRow(current), read: input.read })) {
      return { kind: "stale" };
    }
    await transaction.evaluator.updateMany({
      where: { ...scope, archivedAt: null },
      data: {
        config: jsonInput(input.config),
        engine: engineInput(input.engine),
        updatedAt: readAt,
      },
    });
    const old = mapRow(before);
    await this.#firstVersion({ transaction, evaluator: old, createdById: old.createdById ?? null });
    const from = await transaction.evaluatorVersion.findFirst({
      where: { projectId: input.projectId, evaluatorId: input.id },
      orderBy: { version: "desc" },
      select: { id: true },
    });
    const updated = await transaction.evaluator.findFirst({ where: scope });
    if (!updated) return { kind: "stale" };
    const version = await this.#appendVersion({
      transaction,
      evaluator: updated,
      author: { authorId: null, authorKind: "system" },
      commitMessage: input.commitMessage,
    });
    const created = await transaction.evaluatorVersion.findFirst({
      where: { projectId: input.projectId, evaluatorId: input.id, version },
      select: { id: true },
    });
    if (!from || !created) return { kind: "written", version, labelsMoved: [], labelsLeft: [] };
    return {
      kind: "written",
      version,
      ...(await this.#moveLabels({ transaction, input, from: from.id, to: created.id })),
    };
  }

  /** Moves the labels on `from` onto `to`, and names the ones left on other versions. */
  async #moveLabels({
    transaction,
    input,
    from,
    to,
  }: {
    transaction: VersionTransaction;
    input: AppendEngineMoveInput;
    from: string;
    to: string;
  }): Promise<{ labelsMoved: string[]; labelsLeft: EngineMoveLeftLabel[] }> {
    // Read back after the write, so a label removed or re-pinned meanwhile is not named as moved.
    // Only this write can have put a label on `to`, which this transaction created.
    await transaction.evaluatorVersionLabel.updateMany({
      where: { projectId: input.projectId, evaluatorId: input.id, versionId: from },
      data: { versionId: to, updatedById: null },
    });
    const labels = await transaction.evaluatorVersionLabel.findMany({
      where: { projectId: input.projectId, evaluatorId: input.id },
      orderBy: { label: "asc" },
    });
    const labelsMoved = labels.filter((label) => label.versionId === to).map(({ label }) => label);
    const others = labels.filter((label) => label.versionId !== to);
    const versions = await transaction.evaluatorVersion.findMany({
      where: { projectId: input.projectId, id: { in: others.map((label) => label.versionId) } },
      select: { id: true, version: true },
    });
    const numbers = new Map(versions.map((version) => [version.id, version.version]));
    const labelsLeft = others.flatMap((label) => {
      const version = numbers.get(label.versionId);
      return version === void 0 ? [] : [{ label: label.label, version }];
    });
    return { labelsMoved, labelsLeft };
  }

  async backfillFirstVersion(input: {
    evaluator: Evaluator;
    createdById: string | null;
  }): Promise<boolean> {
    try {
      return await this.transaction((transaction) => this.#firstVersion({ transaction, ...input }));
    } catch (error) {
      // A concurrent edit wrote version 1 first; the evaluator has versions now.
      if (isVersionRace(error)) return false;
      throw error;
    }
  }

  /** Version 1 from the row as it stands; false when the evaluator already has versions. */
  async #firstVersion(input: {
    transaction: VersionTransaction;
    evaluator: Evaluator;
    createdById: string | null;
  }): Promise<boolean> {
    const { transaction, evaluator } = input;
    const existing = await transaction.evaluatorVersion.count({
      where: { projectId: evaluator.projectId, evaluatorId: evaluator.id },
    });
    if (existing > 0) return false;
    await transaction.evaluatorVersion.create({
      data: {
        id: generate("evaluatorversion").toString(),
        projectId: evaluator.projectId,
        evaluatorId: evaluator.id,
        version: 1,
        name: evaluator.name,
        type: evaluator.type,
        config: jsonInput(evaluatorConfigSchema.safeParse(evaluator.config).data ?? {}),
        ...engineSnapshot(evaluator.engine),
        workflowId: evaluator.workflowId,
        workflowVersionId: evaluator.workflowVersionId ?? null,
        authorId: input.createdById,
        authorKind: input.createdById ? "user" : "system",
        createdAt: evaluator.createdAt,
      },
    });
    if (input.createdById) {
      await transaction.evaluator.updateMany({
        where: { projectId: evaluator.projectId, id: evaluator.id, createdById: null },
        data: { createdById: input.createdById, updatedAt: evaluator.updatedAt },
      });
    }
    return true;
  }

  /**
   * Writes the row and appends the next version in one transaction, when the write changed what a
   * version holds. The evaluator's row lock orders writers of one evaluator and leaves others
   * alone; the unique version number catches a version 1 a backfill wrote meanwhile.
   */
  async #writeWithVersion(input: {
    projectId: string;
    id: string;
    author: EvaluatorWriteAuthor | undefined;
    commitMessage: string | undefined;
    onWorkflowId?: string;
    onRead?: UpdatePersistedEvaluatorInput["onRead"];
    restore?: { workflowId: string | null };
    data: Prisma.EvaluatorUncheckedUpdateInput;
  }) {
    for (let attempt = 1; attempt <= VERSION_WRITE_ATTEMPTS; attempt += 1) {
      try {
        return await this.database.$transaction((transaction) =>
          this.#writeOnce({ transaction, ...input }),
        );
      } catch (error) {
        if (isVersionRace(error)) continue;
        if (isRecordNotFoundError(error)) throw new EvaluatorNotFoundError(input.id);
        throw error;
      }
    }
    throw new Error(
      `Evaluator ${input.id} lost the version number race ${VERSION_WRITE_ATTEMPTS} times`,
    );
  }

  async #writeOnce(input: {
    transaction: VersionWriteTransaction;
    projectId: string;
    id: string;
    author: EvaluatorWriteAuthor | undefined;
    commitMessage: string | undefined;
    onWorkflowId?: string;
    onRead?: UpdatePersistedEvaluatorInput["onRead"];
    restore?: { workflowId: string | null };
    data: Prisma.EvaluatorUncheckedUpdateInput;
  }) {
    const { transaction, restore } = input;
    // Takes the row lock before the read, so `before` and the latest version are the last
    // committed writer's.
    await transaction.$queryRaw`
      SELECT "id" FROM "Evaluator"
      WHERE "id" = ${input.id} AND "projectId" = ${input.projectId} FOR UPDATE`;
    const before = await transaction.evaluator.findFirst({
      where: { id: input.id, projectId: input.projectId },
    });
    if (!before) throw new EvaluatorNotFoundError(input.id);
    assertOnWorkflow({ row: before, workflowId: input.onWorkflowId });
    if (input.onRead && readDiffers({ row: mapRow(before), read: input.onRead })) {
      throw new EvaluatorReadStaleError(input.id);
    }
    if (restore?.workflowId && restore.workflowId !== before.workflowId) {
      await this.#assertWorkflowFree({ ...input, workflowId: restore.workflowId });
    }
    const updated = await transaction.evaluator.update({
      where: { id: input.id, projectId: input.projectId },
      data: {
        ...input.data,
        ...(input.author ? { updatedById: input.author.authorId } : {}),
      },
    });
    const changed = evaluatorVersionChanged({ before: mapRow(before), after: mapRow(updated) });
    if (!changed) {
      if (!restore) return { row: updated, version: null };
      const { updatedAt, updatedById } = before;
      const row = await transaction.evaluator.update({
        where: { id: input.id, projectId: input.projectId },
        data: { updatedAt, updatedById },
      });
      return { row, version: null };
    }
    const old = mapRow(before);
    await this.#firstVersion({ transaction, evaluator: old, createdById: old.createdById ?? null });
    const version = await this.#appendVersion({
      transaction,
      evaluator: updated,
      author: input.author,
      commitMessage: input.commitMessage,
    });
    return { row: updated, version };
  }

  /** Refuses a workflow another evaluator runs; restores of one workflow wait for each other. */
  async #assertWorkflowFree(input: {
    transaction: VersionWriteTransaction;
    projectId: string;
    id: string;
    workflowId: string;
  }): Promise<void> {
    const { transaction, projectId, id, workflowId } = input;
    await transaction.$executeRaw`
      ${skipTenantCheck({
        // An advisory lock on one project's workflow reads no table.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT pg_advisory_xact_lock(hashtextextended(${`evaluator-workflow:${projectId}:${workflowId}`}, 0))`;
    const owner = await transaction.evaluator.findFirst({
      where: { projectId, workflowId, archivedAt: null, id: { not: id } },
      select: { id: true },
    });
    if (owner) throw new EvaluatorWorkflowAlreadyAssignedError(workflowId);
  }

  async #appendVersion(input: {
    transaction: VersionTransaction;
    evaluator: {
      id: string;
      projectId: string;
      name: string;
      type: string;
      config: Prisma.JsonValue;
      engine?: unknown;
      workflowId: string | null;
      workflowVersionId?: string | null;
    };
    author: EvaluatorWriteAuthor | undefined;
    commitMessage: string | undefined;
  }): Promise<number> {
    const { transaction, evaluator } = input;
    const latest = await transaction.evaluatorVersion.findFirst({
      where: { projectId: evaluator.projectId, evaluatorId: evaluator.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    await transaction.evaluatorVersion.create({
      data: {
        id: generate("evaluatorversion").toString(),
        projectId: evaluator.projectId,
        evaluatorId: evaluator.id,
        version,
        name: evaluator.name,
        type: evaluator.type,
        config: jsonInput(evaluatorConfigSchema.safeParse(evaluator.config).data ?? {}),
        ...engineSnapshot(evaluator.engine),
        workflowId: evaluator.workflowId,
        workflowVersionId: evaluator.workflowVersionId ?? null,
        commitMessage: input.commitMessage ?? null,
        authorId: input.author?.authorId ?? null,
        authorKind: input.author?.authorKind ?? "system",
      },
    });
    return version;
  }
}

function isIdCollision(error: unknown): boolean {
  const targets = uniqueConstraintTargets(error);
  return targets.includes("id") || targets.includes("Evaluator_pkey");
}

function isSlugCollision(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("Unique constraint") &&
    error.message.includes("slug")
  );
}

function assertOnWorkflow(input: {
  row: { id: string; type: string; workflowId: string | null };
  workflowId: string | undefined;
}): void {
  const { row, workflowId } = input;
  if (workflowId === void 0) return;
  if (row.type === "workflow" && row.workflowId === workflowId) return;
  throw new EvaluatorWorkflowChangedError({ evaluatorId: row.id, workflowId });
}
