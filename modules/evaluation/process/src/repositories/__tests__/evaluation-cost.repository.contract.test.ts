import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The cost ledger's contract, run against the memory twin always and the
 * Postgres one when `LANGWATCH_TEST_DATABASE_URL` names a test database.
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  EvaluationCostAlreadyRecordedError,
  type EvaluationCostRepository,
  type EvaluationCostRow,
} from "../evaluation-cost.repository.ts";
import { MemoryEvaluationCostRepository } from "../memory/memory.evaluation-cost.repository.ts";
import { PrismaEvaluationCostRepository } from "../prisma/prisma.evaluation-cost.repository.ts";

type Backend = Readonly<{
  repository: () => EvaluationCostRepository;
  projectId: () => string;
  otherProjectId: () => string;
}>;

function row(overrides: Partial<EvaluationCostRow> & { id: string }): EvaluationCostRow {
  return {
    projectId: "project-1",
    isGuardrail: false,
    evaluatorName: "Faithfulness",
    evaluatorId: "ragas/faithfulness",
    traceId: "trace-1",
    amount: 0.25,
    currency: "USD",
    ...overrides,
  };
}

function contractCases(backend: Backend): void {
  const seed = (overrides: Partial<EvaluationCostRow> & { id: string }) =>
    row({ projectId: backend.projectId(), ...overrides });

  describe("when the ledger holds nothing for the run", () => {
    /** @scenario "The memory and Postgres evaluation cost ledgers answer alike" */
    it("answers absence with undefined rather than a refusal", async () => {
      const repository = backend.repository();

      await expect(
        repository.findById({ id: "evaluation-cost:absent", projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
    });

    it("reads a written row back by its id", async () => {
      const repository = backend.repository();
      const id = `evaluation-cost:${randomUUID()}`;

      await repository.create(seed({ id }));

      await expect(repository.findById({ id, projectId: backend.projectId() })).resolves.toEqual({
        id,
      });
    });
  });

  describe("when a public evaluate door writes its own ledger entry", () => {
    /** @scenario "A public evaluate call writes its cost to the ledger" */
    it("reads the entry back by its id, inside its project only", async () => {
      const repository = backend.repository();
      const id = `cost_${randomUUID()}`;

      await repository.createEntry({
        id,
        projectId: backend.projectId(),
        costType: "GUARDRAIL",
        costName: "Toxicity",
        referenceType: "CHECK",
        referenceId: "monitor-1",
        amount: 0.01,
        currency: "USD",
        extraInfo: { trace_id: "trace-1" },
      });

      await expect(repository.findById({ id, projectId: backend.projectId() })).resolves.toEqual({
        id,
      });
      await expect(
        repository.findById({ id, projectId: backend.otherProjectId() }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when a test of an unsaved online evaluation writes its cost", () => {
    /** @scenario "Each call's cost is a Cost row of type EVALUATION_TEST" */
    it("reads the EVALUATION_TEST entry on the project back by its id", async () => {
      const repository = backend.repository();
      const id = `evaluationtest_${randomUUID()}`;

      await repository.createEntry({
        id,
        projectId: backend.projectId(),
        costType: "EVALUATION_TEST",
        costName: "langevals/llm_boolean",
        referenceType: "PROJECT",
        referenceId: backend.projectId(),
        amount: 0.002,
        currency: "USD",
        extraInfo: { trace_id: "trace-1", user_id: "user-1" },
      });

      await expect(repository.findById({ id, projectId: backend.projectId() })).resolves.toEqual({
        id,
      });
    });

    /** @scenario "A test reports nothing and never counts toward the daily cap" */
    it("leaves test rows out of a monitor's daily cap seed, even one naming the monitor and day", async () => {
      const repository = backend.repository();
      const monitorId = `monitor-${randomUUID()}`;
      const capDay = "2026-12-13";
      await repository.createEntry({
        id: `evaluationtest_${randomUUID()}`,
        projectId: backend.projectId(),
        costType: "EVALUATION_TEST",
        costName: "langevals/llm_boolean",
        referenceType: "CHECK",
        referenceId: monitorId,
        amount: 0.002,
        currency: "USD",
        extraInfo: { trace_id: "trace-1", user_id: "user-1", daily_cap_day: capDay },
      });
      const now = nowEpochMs();

      await expect(
        repository.findMonitorSpend({
          projectId: backend.projectId(),
          monitorId,
          capDay,
          from: now - 60_000,
          to: now + 60_000,
        }),
      ).resolves.toEqual({ amount: 0, calls: 0, spendIds: [] });
    });
  });

  describe("when the same run is recorded twice", () => {
    it("refuses the second write rather than billing the project again", async () => {
      const repository = backend.repository();
      const id = `evaluation-cost:${randomUUID()}`;
      await repository.create(seed({ id }));

      await expect(repository.create(seed({ id, amount: 9 }))).rejects.toBeInstanceOf(
        EvaluationCostAlreadyRecordedError,
      );
      await expect(repository.findById({ id, projectId: backend.projectId() })).resolves.toEqual({
        id,
      });
    });
  });

  describe("when a monitor's spend for a day is summed", () => {
    /** @scenario "A missing counter is seeded from the day's cost rows" */
    it("adds the monitor's online runs held that day and written in the window, leaving out the rest and the REST door's rows", async () => {
      const repository = backend.repository();
      const monitorId = `monitor-${randomUUID()}`;
      const capDay = "2026-12-13";
      const firstId = `evaluation-cost:${randomUUID()}`;
      const secondId = `evaluation-cost:${randomUUID()}`;
      const counted = [firstId, secondId];
      await repository.create(
        seed({
          id: firstId,
          evaluatorId: monitorId,
          amount: 0.5,
          capDay,
        }),
      );
      await repository.create(
        seed({
          id: secondId,
          evaluatorId: monitorId,
          amount: 0.45,
          capDay,
        }),
      );
      await repository.create(
        seed({
          id: `evaluation-cost:${randomUUID()}`,
          evaluatorId: monitorId,
          amount: 3,
          isGuardrail: true,
          capDay,
        }),
      );
      await repository.create(
        seed({
          id: `evaluation-cost:${randomUUID()}`,
          evaluatorId: "monitor-other",
          amount: 7,
          capDay,
        }),
      );
      await repository.create(
        row({
          id: `evaluation-cost:${randomUUID()}`,
          projectId: backend.otherProjectId(),
          evaluatorId: monitorId,
          amount: 11,
          capDay,
        }),
      );
      await repository.create(
        seed({ id: `evaluation-cost:${randomUUID()}`, evaluatorId: monitorId, amount: 0, capDay }),
      );
      await repository.create(
        seed({
          id: `evaluation-cost:${randomUUID()}`,
          evaluatorId: monitorId,
          amount: 2,
          capDay: "2026-12-12",
        }),
      );
      await repository.createEntry({
        id: randomUUID(),
        projectId: backend.projectId(),
        costType: "TRACE_CHECK",
        costName: "Faithfulness",
        referenceType: "CHECK",
        referenceId: monitorId,
        amount: 5,
        currency: "USD",
        extraInfo: { trace_id: "trace-rest" },
      });
      await repository.create(
        seed({ id: `evaluation-cost:${randomUUID()}`, evaluatorId: monitorId, amount: 4 }),
      );
      const now = nowEpochMs();

      const today = await repository.findMonitorSpend({
        projectId: backend.projectId(),
        monitorId,
        capDay,
        from: now - 60_000,
        to: now + 60_000,
      });
      const tomorrow = await repository.findMonitorSpend({
        projectId: backend.projectId(),
        monitorId,
        capDay,
        from: now + 60_000,
        to: now + 120_000,
      });

      expect(today.calls).toBe(2);
      expect(today.spendIds.toSorted()).toEqual(counted.toSorted());
      expect(today.amount).toBeCloseTo(0.95, 9);
      expect(tomorrow).toEqual({ amount: 0, calls: 0, spendIds: [] });
    });
  });

  describe("when the row belongs to another project", () => {
    it("never reads it back for this one", async () => {
      const repository = backend.repository();
      const id = `evaluation-cost:${randomUUID()}`;
      await repository.create(row({ id, projectId: backend.otherProjectId() }));

      await expect(
        repository.findById({ id, projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(
        repository.findById({ id, projectId: backend.otherProjectId() }),
      ).resolves.toEqual({ id });
    });
  });
}

describe("given the memory evaluation cost repository", () => {
  let repository: EvaluationCostRepository;

  beforeEach(() => {
    repository = MemoryEvaluationCostRepository.create();
  });

  contractCases({
    repository: () => repository,
    projectId: () => "project-1",
    otherProjectId: () => "project-2",
  });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("evaluation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres evaluation cost repository", () => {
  const namespace = `evaluation-cost-contract-${randomUUID()}`;
  let projectId = "";
  let otherProjectId = "";

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
    });
    const project = (slug: string) =>
      database().project.create({
        data: {
          name: slug,
          slug,
          apiKey: slug,
          teamId: team.id,
          language: "typescript",
          framework: "other",
        },
        select: { id: true },
      });
    projectId = (await project(`${namespace}-a`)).id;
    otherProjectId = (await project(`${namespace}-b`)).id;
  });

  beforeEach(async () => {
    await cleanupTestRows(database(), [
      ["cost", { projectId }],
      ["cost", { projectId: otherProjectId }],
    ]);
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["cost", { projectId }],
      ["cost", { projectId: otherProjectId }],
      ["project", { id: { in: [projectId, otherProjectId] } }],
      ["team", { slug: namespace }],
      ["organization", { slug: namespace }],
    ]);
  });

  contractCases({
    repository: () => PrismaEvaluationCostRepository.create({ prisma: database() }),
    projectId: () => projectId,
    otherProjectId: () => otherProjectId,
  });
});
import { createLogger } from "@langwatch/observability";
