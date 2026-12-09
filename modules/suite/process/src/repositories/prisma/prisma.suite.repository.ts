import { skipTenantCheck } from "@langwatch/prisma-client";
import { isUniqueConstraintError } from "@langwatch/prisma-client/errors";
import { type Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { parseEvaluatorAttachments, type EvaluatorAttachment } from "@langwatch/scenario-contract";
import {
  CLI_EPHEMERAL_LABEL,
  parseSuiteScope,
  planNameKey,
  PLAN_NAME_LOCK_PREFIX,
  suiteSchema,
  SuiteNotFoundError,
  type CreateSuiteCommand,
  type RunPlanConfigInput,
  type Suite,
  type SuiteIdInput,
  type SuiteScope,
  type UpdateSuiteCommand,
} from "@langwatch/suite-contract";
import { type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import { SuiteRepository } from "../suite.repository.ts";

/**
 * Max wall-clock the locked transaction may run, the wait for the lock included. The body
 * is three small queries; the budget is for the queue in front of it when many runs of one
 * plan name start together — Prisma's 5s default fails the tail of that queue.
 */
const PLAN_NAME_TXN_TIMEOUT_MS = 15_000;
const PLAN_NAME_TXN_MAX_WAIT_MS = 10_000;

/** A stored row also holds `fields` and `evaluators`, which a Suite does not carry. */
const storedSuiteSchema = z.object(suiteSchema.shape);

function mapSuite(row: unknown): Suite {
  return storedSuiteSchema.parse(row);
}

function nextAvailableSlug(baseSlug: string, existingSlugs: string[]): string {
  const existing = new Set(existingSlugs);
  if (!existing.has(baseSlug)) return baseSlug;

  let suffix = 2;
  while (existing.has(`${baseSlug}-${suffix}`)) suffix += 1;
  return `${baseSlug}-${suffix}`;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "run-plan"
  );
}

/**
 * Only what this repository touches, so composition names the slice it needs
 * rather than the whole generated client.
 */
type SuiteDatabase = Pick<
  PrismaClient,
  "scenario" | "simulationSuite" | "$transaction" | "$executeRaw" | "$queryRaw"
>;

const projectIdRowsSchema = z.array(z.object({ projectId: z.string() }));

/** The run plan a NAME joins. */
function joinablePlanWhere(input: {
  projectId: string;
  name: string;
}): Prisma.SimulationSuiteWhereInput {
  return {
    projectId: input.projectId,
    kind: "run_plan",
    archivedAt: null,
    name: { equals: input.name.trim(), mode: "insensitive" },
    // The command line's throwaway rows are archived as soon as the run is
    // queued: joining one attaches this run to a plan about to disappear.
    NOT: { labels: { has: CLI_EPHEMERAL_LABEL } },
  };
}

const JOINABLE_PLAN_ORDER: Prisma.SimulationSuiteOrderByWithRelationInput[] = [
  { updatedAt: "desc" },
  { createdAt: "desc" },
  { id: "desc" },
];

export class PrismaSuiteRepository extends SuiteRepository {
  static create(database: SuiteDatabase): PrismaSuiteRepository {
    return new PrismaSuiteRepository(database);
  }

  private constructor(private readonly database: SuiteDatabase) {
    super();
  }

  // Arrow instance properties: `SuiteRepository` declares property-typed
  // members (a test asserts on `repo.create` without calling it) and a
  // subclass must match that member kind. Nothing extends or enumerates
  // this class, so the conversion is safe.
  create = async (input: CreateSuiteCommand & { id: string; slug: string }): Promise<Suite> => {
    const row = await this.database.simulationSuite.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        name: input.name,
        slug: input.slug,
        kind: "run_plan",
        description: input.description ?? null,
        scenarioIds: input.scenarioIds,
        scope: input.scope ? (input.scope as Prisma.InputJsonValue) : void 0,
        targets: input.targets as Prisma.InputJsonValue,
        repeatCount: input.repeatCount,
        labels: input.labels,
        simulatorModel: input.simulatorModel ?? null,
        judgeModel: input.judgeModel ?? null,
        traceQuietPeriodMs: input.traceQuietPeriodMs ?? null,
        traceWaitTimeoutMs: input.traceWaitTimeoutMs ?? null,
        runOneAtATime: input.runOneAtATime ?? false,
      },
    });
    return mapSuite(row);
  };

  async findAll(input: { projectId: string; includeArchived?: boolean }): Promise<Suite[]> {
    const rows = await this.database.simulationSuite.findMany({
      where: {
        projectId: input.projectId,
        kind: "run_plan",
        ...(input.includeArchived ? {} : { archivedAt: null }),
      },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(mapSuite);
  }

  /** Every project's id: the replay step walks them one tenant at a time. */
  async findProjectIdsHoldingSuites(): Promise<string[]> {
    const rows = await this.database.$queryRaw<unknown[]>`
      SELECT DISTINCT "projectId" FROM "SimulationSuite" ORDER BY "projectId" ASC
      ${skipTenantCheck({
        // Suite replay walks every project holding suites (upgrade step, worker)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return projectIdRowsSchema.parse(rows).map((row) => row.projectId);
  }

  async resolveDynamicRunMembership(input: SuiteIdInput): Promise<string[]> {
    return this.database.$transaction(async (transaction) => {
      // The row lock is by id and projectId alone. A `kind`/`archivedAt` predicate here would
      // only ever narrow which row this locks, never widen it — and a plan row's kind is
      // "run_plan" (see `create` above), not "custom", so a `kind = 'custom'` predicate locked
      // zero rows and let two runs of the same plan each write a scenarioIds list from a read
      // the other had already moved past.
      await transaction.$executeRaw`
        SELECT id
        FROM "SimulationSuite"
        WHERE id = ${input.id}
          AND "projectId" = ${input.projectId}
        FOR UPDATE
      `;

      const suite = await transaction.simulationSuite.findFirst({
        where: {
          id: input.id,
          projectId: input.projectId,
          kind: "run_plan",
          archivedAt: null,
        },
        select: { scenarioIds: true, scope: true },
      });
      if (!suite) {
        throw new SuiteNotFoundError(input.id);
      }

      const scope = parseSuiteScope(suite.scope);
      if (scope.mode === "scenarios") {
        return suite.scenarioIds;
      }

      const scenarios = await transaction.scenario.findMany({
        where: {
          projectId: input.projectId,
          archivedAt: null,
          ...(scope.mode === "test_suites" ? { testSuiteId: { in: scope.testSuiteIds } } : {}),
          ...(scope.mode === "labels" ? { labels: { hasSome: scope.labels } } : {}),
        },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      const scenarioIds = scenarios.map((scenario) => scenario.id);

      await transaction.simulationSuite.update({
        where: { id: input.id, projectId: input.projectId },
        data: { scenarioIds },
      });
      return scenarioIds;
    });
  }

  async resolveScopeMembership(input: { projectId: string; scope: SuiteScope }): Promise<string[]> {
    if (input.scope.mode === "scenarios") return [];
    if (input.scope.mode === "all") {
      const scenarios = await this.database.scenario.findMany({
        where: { projectId: input.projectId, archivedAt: null },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      return scenarios.map((scenario) => scenario.id);
    }

    const scenarios = await this.database.scenario.findMany({
      where: {
        projectId: input.projectId,
        archivedAt: null,
        ...(input.scope.mode === "test_suites"
          ? { testSuiteId: { in: input.scope.testSuiteIds } }
          : {}),
        ...(input.scope.mode === "labels" ? { labels: { hasSome: input.scope.labels } } : {}),
      },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    return scenarios.map((scenario) => scenario.id);
  }

  async findPlanEvaluators(input: SuiteIdInput): Promise<EvaluatorAttachment[]> {
    const row = await this.database.simulationSuite.findFirst({
      where: { id: input.id, projectId: input.projectId },
      select: { evaluators: true },
    });
    return row ? parseEvaluatorAttachments(row.evaluators) : [];
  }

  async findPlanIdsByName(input: { projectId: string; name: string }): Promise<string[]> {
    const row = await this.database.simulationSuite.findFirst({
      where: joinablePlanWhere(input),
      orderBy: JOINABLE_PLAN_ORDER,
      select: { id: true },
    });
    return row ? [row.id] : [];
  }

  async findOrCreatePlanByName(input: {
    id: string;
    projectId: string;
    name: string;
    scope: SuiteScope;
    targets: Suite["targets"];
    scenarioIds: string[];
    config: RunPlanConfigInput;
  }): Promise<{ suite: Suite; created: boolean }> {
    const storedConfig = {
      scope: input.scope as Prisma.InputJsonValue,
      targets: input.targets as Prisma.InputJsonValue,
      repeatCount: input.config.repeatCount ?? 1,
      simulatorModel: input.config.simulatorModel ?? null,
      judgeModel: input.config.judgeModel ?? null,
      traceQuietPeriodMs: input.config.traceQuietPeriodMs ?? null,
      traceWaitTimeoutMs: input.config.traceWaitTimeoutMs ?? null,
      ...(input.config.runOneAtATime === undefined
        ? {}
        : { runOneAtATime: input.config.runOneAtATime }),
      scenarioIds: input.scenarioIds,
      ...(input.config.evaluators === undefined ? {} : { evaluators: input.config.evaluators }),
    };
    const baseSlug = slugify(input.name) || "run-plan";

    const resolveUnderLock = () =>
      this.database.$transaction(
        async (transaction) => {
          const lockKey = `${PLAN_NAME_LOCK_PREFIX}${input.projectId}:${planNameKey(input.name)}`;
          await transaction.$executeRaw` ${skipTenantCheck({
            // Advisory lock only, the key is project-bounded.
            SKIP_TENANT_CHECK: true,
          })}
SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

          const existing = await transaction.simulationSuite.findFirst({
            where: joinablePlanWhere(input),
            orderBy: JOINABLE_PLAN_ORDER,
          });
          if (existing) {
            const row = await transaction.simulationSuite.update({
              where: { id: existing.id, projectId: input.projectId },
              data: storedConfig,
            });
            return { suite: mapSuite(row), created: false };
          }

          const slugRows = await transaction.simulationSuite.findMany({
            where: {
              projectId: input.projectId,
              slug: { startsWith: baseSlug },
              archivedAt: null,
            },
            select: { slug: true },
          });
          const slug = nextAvailableSlug(
            baseSlug,
            slugRows.map((candidate) => candidate.slug),
          );
          const row = await transaction.simulationSuite.create({
            data: {
              id: input.id,
              projectId: input.projectId,
              name: input.name.trim(),
              slug,
              kind: "run_plan",
              labels: [],
              ...storedConfig,
            },
          });
          return { suite: mapSuite(row), created: true };
        },
        { timeout: PLAN_NAME_TXN_TIMEOUT_MS, maxWait: PLAN_NAME_TXN_MAX_WAIT_MS },
      );

    try {
      return await resolveUnderLock();
    } catch (error) {
      // The name lock holds two runs of ONE name apart, so a slug taken here
      // was taken by a plan of another name that slugifies the same way. A
      // failed statement aborts its transaction, so the retry is the whole
      // locked block, which picks a free slug on its second read.
      if (isUniqueConstraintError(error)) {
        return resolveUnderLock();
      }
      throw error;
    }
  }

  async findById(input: SuiteIdInput): Promise<Suite | null> {
    const row = await this.database.simulationSuite.findFirst({
      where: {
        id: input.id,
        projectId: input.projectId,
        kind: "run_plan",
        archivedAt: null,
      },
    });
    return row ? mapSuite(row) : null;
  }

  async findBySlug(input: { projectId: string; slug: string }): Promise<Suite | null> {
    const row = await this.database.simulationSuite.findFirst({
      where: {
        projectId: input.projectId,
        slug: input.slug,
        kind: "run_plan",
        archivedAt: null,
      },
    });
    return row ? mapSuite(row) : null;
  }

  async saveManagedRunAll(input: {
    id: string;
    projectId: string;
    name: string;
    baseSlug: string;
    label: string;
    scenarioIds: string[];
    targets?: Suite["targets"];
  }): Promise<Suite> {
    const row = await this.database.$transaction(async (transaction) => {
      const lockKey = `suite-managed:${input.projectId}:${input.label}`;
      await transaction.$executeRaw` ${skipTenantCheck({
        // Advisory lock only, the key is project-bounded.
        SKIP_TENANT_CHECK: true,
      })}
SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const existing = await transaction.simulationSuite.findFirst({
        where: {
          projectId: input.projectId,
          labels: { has: input.label },
          kind: "run_plan",
          archivedAt: null,
        },
        orderBy: { createdAt: "asc" },
      });
      if (existing) {
        return transaction.simulationSuite.update({
          where: { id: existing.id, projectId: input.projectId },
          data: {
            scenarioIds: input.scenarioIds,
            ...(input.targets === void 0
              ? {}
              : { targets: input.targets as Prisma.InputJsonValue }),
          },
        });
      }

      const slugRows = await transaction.simulationSuite.findMany({
        where: {
          projectId: input.projectId,
          slug: { startsWith: input.baseSlug },
          archivedAt: null,
        },
        select: { slug: true },
      });
      const slug = nextAvailableSlug(
        input.baseSlug,
        slugRows.map((candidate) => candidate.slug),
      );
      return transaction.simulationSuite.create({
        data: {
          id: input.id,
          projectId: input.projectId,
          name: input.name,
          slug,
          kind: "run_plan",
          scenarioIds: input.scenarioIds,
          targets: (input.targets ?? []) as Prisma.InputJsonValue,
          repeatCount: 1,
          labels: [input.label],
        },
      });
    });
    return mapSuite(row);
  }

  update = async (
    input: Omit<UpdateSuiteCommand, "fields"> & { slug?: string },
  ): Promise<Suite> => {
    const { id, projectId, slug, scope, targets, evaluators, ...data } = input;
    const row = await this.database.simulationSuite.update({
      where: { id, projectId, kind: "run_plan", archivedAt: null },
      data: {
        ...data,
        ...(slug === void 0 ? {} : { slug }),
        ...(scope === void 0 ? {} : { scope: scope as Prisma.InputJsonValue }),
        ...(targets === void 0 ? {} : { targets: targets as Prisma.InputJsonValue }),
        ...(evaluators === void 0 ? {} : { evaluators }),
      },
    });
    return mapSuite(row);
  };

  archive = async (
    input: SuiteIdInput & { archivedAt: Instant; archivedSlug: string },
  ): Promise<Suite> => {
    const row = await this.database.simulationSuite.update({
      where: { id: input.id, projectId: input.projectId, kind: "run_plan" },
      data: { archivedAt: toDate(input.archivedAt), slug: input.archivedSlug },
    });
    return mapSuite(row);
  };
}
