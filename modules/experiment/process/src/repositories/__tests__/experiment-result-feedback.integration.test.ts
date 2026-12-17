/**
 * @see specs/experiment-result-feedback.feature
 * @integration
 * @vitest-environment node
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaTenancyGuardService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  sampleEntry,
  sampleEvent,
  storedByCarryOver,
  storedByLiveRun,
} from "../../__tests__/support/carry-over-cell.ts";
import { getResultKey } from "../../rules/experiment-result-feedback-key.rules.ts";
import {
  FEEDBACK_ERASURE_BATCH,
  PrismaExperimentResultFeedbackRepository,
} from "../prisma/prisma.experiment-result-feedback.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("experiment-result-feedback-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
/** Guarded as a worker's own client, since an erasure runs across projects. */
const guarded = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("experiment-result-feedback-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const namespace = `result-feedback-${randomUUID()}`;
let teamId = "";
let organizationId = "";
let projectId = "";
let otherProjectId = "";

const database = (): PrismaClient => {
  if (!connection) throw new Error("DATABASE_URL is required for result feedback tests");
  return connection.client;
};

const write = (
  overrides: Partial<Parameters<PrismaExperimentResultFeedbackRepository["upsert"]>[0]>,
) => ({
  id: `feedback_${randomUUID()}`,
  projectId,
  experimentId: "experiment_1",
  resultKey: "v1:key",
  runId: "run_1",
  rowIndex: 0,
  targetId: "target_a",
  traceId: "trace_1",
  userId: "user_ana",
  verdict: "down" as const,
  comment: null,
  ...overrides,
});

describe.skipIf(!databaseUrl)("Experiment result feedback persistence", () => {
  beforeAll(async () => {
    const db = database();
    const organization = await db.organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await db.team.create({
      data: { name: namespace, slug: namespace, organizationId },
    });
    teamId = team.id;
    const projects = await Promise.all(
      ["main", "other"].map((suffix) =>
        db.project.create({
          data: {
            name: `${namespace}-${suffix}`,
            slug: `${namespace}-${suffix}`,
            apiKey: `${namespace}-${suffix}`,
            teamId,
            language: "typescript",
            framework: "other",
          },
        }),
      ),
    );
    projectId = projects[0]!.id;
    otherProjectId = projects[1]!.id;
  });

  beforeEach(async () => {
    await cleanupTestRows(database(), [
      ["experimentResultFeedback", { projectId: { in: [projectId, otherProjectId] } }],
      ["experiment", { projectId: { in: [projectId, otherProjectId] } }],
    ]);
  });

  afterAll(async () => {
    try {
      if (projectId) {
        await cleanupTestRows(database(), [
          ["experimentResultFeedback", { projectId: { in: [projectId, otherProjectId] } }],
          ["experiment", { projectId: { in: [projectId, otherProjectId] } }],
          ["project", { id: { in: [projectId, otherProjectId] } }],
          ["team", { id: teamId }],
          ["organization", { id: organizationId }],
        ]);
      }
    } finally {
      await connection?.closeOnce();
      await guarded?.closeOnce();
    }
  });

  /** @scenario "Stored verdicts keep one row per person and stay inside their project" */
  it("keeps one row per person per output, and nothing crosses a project", async () => {
    const repository = PrismaExperimentResultFeedbackRepository.create({ prisma: database() });

    const first = await repository.upsert(write({}));
    const changed = await repository.upsert(write({ verdict: "up", comment: "better" }));
    await repository.upsert(write({ userId: "user_ben" }));
    await repository.upsert(write({ projectId: otherProjectId }));

    expect(changed).toMatchObject({ id: first.id, verdict: "up", comment: "better" });
    const mine = await repository.findOfExperiment({
      projectId,
      experimentId: "experiment_1",
      limit: 10,
    });
    expect(
      mine.map((row) => row.userId).toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["user_ana", "user_ben"]);

    const own = { projectId, experimentId: "experiment_1", id: first.id, userId: "user_ana" };
    expect(
      await Promise.all([
        repository.hasOwn(own),
        repository.hasOwn({ ...own, experimentId: "experiment_2" }),
        repository.hasOwn({ ...own, userId: "user_ben" }),
        repository.hasOwn({ ...own, projectId: otherProjectId }),
      ]),
    ).toEqual([true, false, false, false]);

    const refused = await repository.removeOwn({
      projectId: otherProjectId,
      experimentId: "experiment_1",
      id: first.id,
      userId: "user_ana",
    });
    const wrongPerson = await repository.removeOwn({
      projectId,
      experimentId: "experiment_1",
      id: first.id,
      userId: "user_ben",
    });
    const removed = await repository.removeOwn({
      projectId,
      experimentId: "experiment_1",
      id: first.id,
      userId: "user_ana",
    });

    expect([refused, wrongPerson, removed]).toEqual([false, false, true]);
  });

  /** @scenario "A rating sent without a comment keeps the saved comment" */
  it("keeps the stored comment when a write sends none and clears it on null", async () => {
    const repository = PrismaExperimentResultFeedbackRepository.create({ prisma: database() });
    await repository.upsert(write({ comment: "Too curt" }));

    const kept = await repository.upsert(write({ verdict: "up", comment: undefined }));
    const cleared = await repository.upsert(write({ comment: null }));

    expect(kept.comment).toBe("Too curt");
    expect(cleared.comment).toBeNull();
  });

  /** @scenario "A rating sent without a category keeps the saved category" */
  it("keeps the stored category when a write sends none and clears it on null", async () => {
    const repository = PrismaExperimentResultFeedbackRepository.create({ prisma: database() });
    await repository.upsert(write({ category: "Wrong tone" }));

    const kept = await repository.upsert(write({ verdict: "up", category: undefined }));
    const cleared = await repository.upsert(write({ category: null }));

    expect(kept.category).toBe("Wrong tone");
    expect(cleared.category).toBeNull();
  });

  /** @scenario "Erasing a trace deletes the verdicts given on it" */
  it("deletes the verdicts given on the erased traces only", async () => {
    const repository = PrismaExperimentResultFeedbackRepository.create({ prisma: database() });
    await repository.upsert(write({ resultKey: "v1:a", traceId: "trace_erased" }));
    await repository.upsert(write({ resultKey: "v1:b", traceId: "trace_kept" }));
    await repository.upsert(write({ resultKey: "v1:c", traceId: null }));

    await repository.deleteOfTraces({ projectId, traceIds: ["trace_erased"] });

    const left = await repository.findOfExperiment({
      projectId,
      experimentId: "experiment_1",
      limit: 10,
    });
    expect(left.map((row) => row.resultKey).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "v1:b",
      "v1:c",
    ]);
  });

  /** @scenario "An erasure in Postgres reaches every row and no other person's or project's" */
  it("takes a person off every verdict, then deletes one project's, under the guard", async () => {
    if (!guarded) throw new Error("DATABASE_URL is required for result feedback tests");
    const repository = PrismaExperimentResultFeedbackRepository.create({ prisma: guarded.client });
    const ana = `ana-${namespace}`;
    const many = FEEDBACK_ERASURE_BATCH + 5;
    await database().experimentResultFeedback.createMany({
      data: [
        ...Array.from({ length: many }, (_, index) =>
          write({ resultKey: `v1:${index}`, userId: ana, comment: "Too curt" }),
        ),
        write({ resultKey: "v1:other", projectId: otherProjectId, userId: ana }),
        write({ resultKey: "v1:ben", userId: "user_ben" }),
      ],
    });
    const count = (where: Parameters<PrismaClient["experimentResultFeedback"]["count"]>[0]) =>
      database().experimentResultFeedback.count(where);

    await repository.forgetAuthor({ userId: ana });
    await repository.forgetAuthor({ userId: ana });

    expect(await count({ where: { userId: ana } })).toBe(0);
    expect(await count({ where: { projectId, userId: null, comment: "Too curt" } })).toBe(many);
    expect(await count({ where: { projectId, userId: "user_ben" } })).toBe(1);

    await repository.deleteOfProject({ projectId });
    await repository.deleteOfProject({ projectId });

    expect(await count({ where: { projectId } })).toBe(0);
    expect(await count({ where: { projectId: otherProjectId } })).toBe(1);
  });

  /** @scenario "The key survives a real carry-over through the saved board" */
  it("computes the same key from a cell the next run carries out of the saved board", async () => {
    const event = sampleEvent();
    const live = storedByLiveRun({ event, datasetEntry: sampleEntry });
    const experiment = await database().experiment.create({
      data: {
        id: `experiment_${randomUUID()}`,
        name: namespace,
        slug: namespace,
        type: "EVALUATIONS_V3",
        projectId,
        workbenchState: {},
      },
    });

    const carried = await storedByCarryOver({
      event,
      datasetEntry: sampleEntry,
      copy: async (board) => {
        await database().experiment.update({
          where: { id: experiment.id },
          data: { workbenchState: { results: JSON.parse(JSON.stringify(board)) } },
        });
        const read = await database().experiment.findUniqueOrThrow({
          where: { id: experiment.id },
        });
        return (read.workbenchState as { results: unknown }).results;
      },
    });

    expect(getResultKey(carried)).toBe(getResultKey(live));
  });
});
