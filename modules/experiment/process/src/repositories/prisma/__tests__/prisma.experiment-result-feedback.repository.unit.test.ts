/**
 * @vitest-environment node
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { describe, expect, it, vi } from "vitest";

import {
  FEEDBACK_ERASURE_BATCH,
  PrismaExperimentResultFeedbackRepository,
} from "../prisma.experiment-result-feedback.repository.ts";

/** Statements that change at most one batch of the rows that are left. */
function rowsLeft(total: number) {
  let left = total;
  return () => {
    const changed = Math.min(left, FEEDBACK_ERASURE_BATCH);
    left -= changed;
    return changed;
  };
}

describe("PrismaExperimentResultFeedbackRepository's erasures", () => {
  /** @scenario "An erasure of many verdicts works in batches until none is left" */
  it("deletes a project's verdicts batch by batch, each naming the project", async () => {
    const next = rowsLeft(2 * FEEDBACK_ERASURE_BATCH + 1);
    const deleteMany = vi.fn(async (_args?: unknown) => ({ count: next() }));
    const repository = PrismaExperimentResultFeedbackRepository.create({
      prisma: prismaDouble({ experimentResultFeedback: { deleteMany } }),
    });

    await repository.deleteOfProject({ projectId: "project_1" });

    expect(next()).toBe(0);
    expect(deleteMany.mock.calls.map(([args]) => args)).toEqual(
      Array.from({ length: 4 }, () => ({
        where: { projectId: "project_1" },
        limit: FEEDBACK_ERASURE_BATCH,
      })),
    );
  });

  /** @scenario "An erasure of many verdicts works in batches until none is left" */
  it("takes an author off batch by batch until no row is left", async () => {
    const next = rowsLeft(2 * FEEDBACK_ERASURE_BATCH + 1);
    const executeRaw = vi.fn(async () => next());
    const repository = PrismaExperimentResultFeedbackRepository.create({
      prisma: prismaDouble({ $executeRaw: executeRaw }),
    });

    await repository.forgetAuthor({ userId: "user_ana" });

    expect(next()).toBe(0);
    expect(executeRaw).toHaveBeenCalledTimes(4);
  });
});

describe("PrismaExperimentResultFeedbackRepository's category", () => {
  const write = {
    id: "feedback_1",
    projectId: "project_1",
    experimentId: "experiment_1",
    resultKey: "v1:key",
    runId: "run_1",
    rowIndex: 0,
    targetId: "target_a",
    traceId: null,
    userId: "user_ana",
    verdict: "up" as const,
  };
  const storedRow = {
    ...write,
    comment: null,
    category: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const upsertWith = async (category: string | null | undefined) => {
    const upsert = vi.fn(async (_args: unknown) => storedRow);
    const repository = PrismaExperimentResultFeedbackRepository.create({
      prisma: prismaDouble({ experimentResultFeedback: { upsert } }),
    });
    await repository.upsert({ ...write, category });
    return upsert.mock.calls[0]?.[0] as {
      create: { category: string | null };
      update: { category?: string | null };
    };
  };

  /** @scenario "A rating sent without a category keeps the saved category" */
  it("leaves the stored category alone when none is sent, and replaces it with text or null", async () => {
    const kept = await upsertWith(undefined);
    const set = await upsertWith("Wrong tone");
    const cleared = await upsertWith(null);

    expect(kept.update.category).toBeUndefined();
    expect(kept.create.category).toBeNull();
    expect(set.update.category).toBe("Wrong tone");
    expect(set.create.category).toBe("Wrong tone");
    expect(cleared.update.category).toBeNull();
  });
});
