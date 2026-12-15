/**
 * @vitest-environment node
 *
 * The erasure commits user's erased fact inside its own transaction: a rolled-back erase leaves
 * no erased fact, and a fact that cannot be written rolls the erase back.
 * @see modules/user/specs/data-erasure.feature
 */
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { describe, expect, it, vi } from "vitest";

import { PrismaGdprUserDataEraseRepository } from "../prisma.user-data-erase.repository.ts";

/** The erase transaction's writes, recorded in the order seen. */
function databaseRecording({ failOn }: { failOn?: string } = {}) {
  const writes: string[] = [];
  const outboxRows: unknown[] = [];
  const erasureRows: unknown[] = [];
  const write = (name: string) =>
    vi.fn(async () => {
      if (failOn === name) throw new Error(`${name} unavailable`);
      writes.push(name);
      return { count: 0 };
    });
  const outboxCreateMany = vi.fn(async (args?: { data: unknown }) => {
    if (failOn === "outbox") throw new Error("outbox unavailable");
    const rows = [args?.data].flat();
    outboxRows.push(...rows);
    const keys = rows.map((row) => (row as { messageKey?: unknown } | undefined)?.messageKey);
    writes.push(`outbox:${keys.join(",")}`);
    return { count: rows.length };
  });
  const state = { committed: false };
  const client: PrismaClient = prismaDouble({
    annotation: {
      updateMany: write("annotation.updateMany"),
      deleteMany: write("annotation.deleteMany"),
    },
    shareLink: {
      updateMany: write("shareLink.updateMany"),
      deleteMany: write("shareLink.deleteMany"),
    },
    workflow: {
      updateMany: write("workflow.updateMany"),
      deleteMany: write("workflow.deleteMany"),
    },
    workflowVersion: { deleteMany: write("workflowVersion.deleteMany") },
    llmPromptConfigVersion: {
      updateMany: write("llmPromptConfigVersion.updateMany"),
      deleteMany: write("llmPromptConfigVersion.deleteMany"),
    },
    annotationQueueItem: {
      updateMany: write("annotationQueueItem.updateMany"),
      deleteMany: write("annotationQueueItem.deleteMany"),
    },
    auditLog: { updateMany: write("auditLog.updateMany") },
    annotationQueueMembers: { deleteMany: write("annotationQueueMembers.deleteMany") },
    dashboardsV2: {
      findMany: async () => [],
      updateMany: write("dashboardsV2.updateMany"),
      deleteMany: write("dashboardsV2.deleteMany"),
    },
    dashboardFavourite: { deleteMany: write("dashboardFavourite.deleteMany") },
    dashboard: {
      updateMany: write("dashboard.updateMany"),
      deleteMany: write("dashboard.deleteMany"),
    },
    // The tables an erase that owns a project also clears.
    llmPromptConfig: { findMany: async () => [], deleteMany: write("llmPromptConfig.deleteMany") },
    annotationQueue: { findMany: async () => [], deleteMany: write("annotationQueue.deleteMany") },
    batchEvaluation: { deleteMany: write("batchEvaluation.deleteMany") },
    monitor: { deleteMany: write("monitor.deleteMany") },
    experiment: { deleteMany: write("experiment.deleteMany") },
    annotationQueueScores: { deleteMany: write("annotationQueueScores.deleteMany") },
    datasetRecord: { deleteMany: write("datasetRecord.deleteMany") },
    dataset: { deleteMany: write("dataset.deleteMany") },
    customGraph: { deleteMany: write("customGraph.deleteMany") },
    dashboardWidget: { deleteMany: write("dashboardWidget.deleteMany") },
    trigger: { deleteMany: write("trigger.deleteMany") },
    topic: { deleteMany: write("topic.deleteMany") },
    cost: { deleteMany: write("cost.deleteMany") },
    modelProviderScope: { deleteMany: write("modelProviderScope.deleteMany") },
    project: { deleteMany: write("project.deleteMany") },
    teamUser: { deleteMany: write("teamUser.deleteMany") },
    organizationUser: {
      deleteMany: write("organizationUser.deleteMany"),
      findMany: async () => [{ organizationId: "org_shared" }],
    },
    account: { deleteMany: write("account.deleteMany") },
    session: { deleteMany: write("session.deleteMany") },
    user: {
      delete: vi.fn(async () => {
        if (failOn === "user.delete") throw new Error("user.delete unavailable");
        writes.push("user.delete");
        return { createdAt: ACCOUNT_CREATED_AT };
      }),
    },
    userErasure: {
      create: vi.fn(async (args: { data: unknown }) => {
        erasureRows.push(args.data);
        writes.push("userErasure.create");
        return args.data;
      }),
    },
    processManagerOutbox: { createMany: outboxCreateMany, findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (callback: (prisma: PrismaClient) => Promise<unknown>) => {
      const result = await callback(client);
      state.committed = true;
      return result;
    }),
  });
  const repository = PrismaGdprUserDataEraseRepository.create({ database: client });
  return { repository, writes, state, outboxRows, erasureRows };
}

const ACCOUNT_CREATED_AT = new Date("2024-01-01T00:00:00Z");
const ERASE = { userId: "user-1", projectIds: [], soleOwnedTeamIds: [], soleOwnedOrgIds: [] };

describe("PrismaGdprUserDataEraseRepository's erased fact", () => {
  /** @scenario "An erasure records user's erased fact with the erase" */
  it("appends the erased fact in the erase's transaction, after the user row goes", async () => {
    const { repository, writes, state, outboxRows } = databaseRecording();

    await repository.eraseUserAndOwnedResources(ERASE);

    expect(writes.slice(-3)).toEqual(["user.delete", "userErasure.create", "outbox:user-1:erased"]);
    expect(state.committed).toBe(true);
    expect(JSON.stringify(outboxRows)).toContain('"organizationIds":["org_shared"]');
  });

  /** @scenario "The erased fact names the projects deleted with the account" */
  it("names the projects it deleted, so their data's owners can delete theirs", async () => {
    const { repository, outboxRows } = databaseRecording();

    await repository.eraseUserAndOwnedResources({ ...ERASE, projectIds: ["project_1"] });

    expect(JSON.stringify(outboxRows)).toContain('"erasedProjectIds":["project_1"]');
  });

  /** @scenario "An erased first account leaves no account first-created" */
  it("keeps the erased account's creation time alone, in the erase's transaction", async () => {
    const { repository, erasureRows, state } = databaseRecording();

    await repository.eraseUserAndOwnedResources(ERASE);

    expect(erasureRows).toEqual([{ accountCreatedAt: ACCOUNT_CREATED_AT }]);
    expect(state.committed).toBe(true);
  });

  /** @scenario "An erasure that rolls back records no erased fact" */
  it("writes no erased fact when the erase fails part-way", async () => {
    const { repository, writes, state } = databaseRecording({ failOn: "user.delete" });

    await expect(repository.eraseUserAndOwnedResources(ERASE)).rejects.toThrow(
      "user.delete unavailable",
    );

    expect(writes.filter((write) => write.startsWith("outbox"))).toEqual([]);
    expect(state.committed).toBe(false);
  });

  /** @scenario "An erasure that rolls back records no erased fact" */
  it("rolls the erase back when its fact cannot be written", async () => {
    const { repository, state } = databaseRecording({ failOn: "outbox" });

    await expect(repository.eraseUserAndOwnedResources(ERASE)).rejects.toThrow(
      "outbox unavailable",
    );
    expect(state.committed).toBe(false);
  });
});
