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

/** The erase transaction's writes, for a user who owns nothing, recorded in the order seen. */
function databaseRecording({ failOn }: { failOn?: string } = {}) {
  const writes: string[] = [];
  const outboxRows: unknown[] = [];
  const erasureRows: unknown[] = [];
  const arguments_: Record<string, unknown> = {};
  const write = (name: string) =>
    vi.fn(async (args?: unknown) => {
      arguments_[name] = args;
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
    annotation: { updateMany: write("annotation.updateMany") },
    experimentResultFeedback: { updateMany: write("experimentResultFeedback.updateMany") },
    shareLink: { updateMany: write("shareLink.updateMany") },
    workflow: { updateMany: write("workflow.updateMany") },
    workflowVersion: { deleteMany: write("workflowVersion.deleteMany") },
    llmPromptConfigVersion: { updateMany: write("llmPromptConfigVersion.updateMany") },
    annotationQueueItem: { updateMany: write("annotationQueueItem.updateMany") },
    auditLog: { updateMany: write("auditLog.updateMany") },
    annotationQueueMembers: { deleteMany: write("annotationQueueMembers.deleteMany") },
    dashboardsV2: {
      findMany: async () => [],
      updateMany: write("dashboardsV2.updateMany"),
    },
    dashboardFavourite: { deleteMany: write("dashboardFavourite.deleteMany") },
    dashboard: { updateMany: write("dashboard.updateMany") },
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
  return { repository, writes, state, outboxRows, erasureRows, arguments_ };
}

const ACCOUNT_CREATED_AT = new Date("2024-01-01T00:00:00Z");
const ERASE = { userId: "user-1", projectIds: [], soleOwnedTeamIds: [], soleOwnedOrgIds: [] };

describe("PrismaGdprUserDataEraseRepository's erased fact", () => {
  /** @scenario "Erasing a user keeps the verdicts they gave on stored outputs, without their name" */
  it("detaches the author from the person's feedback before the user row goes", async () => {
    const { repository, writes, arguments_ } = databaseRecording();

    await repository.eraseUserAndOwnedResources(ERASE);

    expect(arguments_["experimentResultFeedback.updateMany"]).toEqual({
      where: { userId: "user-1" },
      data: { userId: null },
    });
    expect(writes.indexOf("experimentResultFeedback.updateMany")).toBeGreaterThanOrEqual(0);
    expect(writes.indexOf("experimentResultFeedback.updateMany")).toBeLessThan(
      writes.indexOf("user.delete"),
    );
  });

  /** @scenario "Erasing a user keeps the verdicts they gave on stored outputs, without their name" */
  it("deletes the feedback of the projects the user owned, by project", async () => {
    const calls: { model: string; method: string; args: unknown }[] = [];
    // Exactly the tables an erase that owns a project touches: any other call throws by name.
    const touched: Record<string, string[]> = {
      annotation: ["updateMany", "deleteMany"],
      experimentResultFeedback: ["updateMany", "deleteMany"],
      shareLink: ["updateMany", "deleteMany"],
      workflow: ["updateMany", "deleteMany"],
      workflowVersion: ["deleteMany"],
      llmPromptConfigVersion: ["updateMany", "deleteMany"],
      llmPromptConfig: ["findMany", "deleteMany"],
      annotationQueueItem: ["updateMany", "deleteMany"],
      annotationQueueScores: ["deleteMany"],
      annotationQueueMembers: ["deleteMany"],
      annotationQueue: ["findMany", "deleteMany"],
      auditLog: ["updateMany"],
      dashboardsV2: ["findMany", "updateMany", "deleteMany"],
      dashboardWidget: ["deleteMany"],
      dashboardFavourite: ["deleteMany"],
      customGraph: ["deleteMany"],
      dashboard: ["updateMany", "deleteMany"],
      batchEvaluation: ["deleteMany"],
      monitor: ["deleteMany"],
      experiment: ["deleteMany"],
      datasetRecord: ["deleteMany"],
      dataset: ["deleteMany"],
      trigger: ["deleteMany"],
      topic: ["deleteMany"],
      cost: ["deleteMany"],
      modelProviderScope: ["deleteMany"],
      project: ["deleteMany"],
      teamUser: ["deleteMany"],
      organizationUser: ["findMany", "deleteMany"],
      roleBinding: ["findMany"],
      customRole: ["findMany"],
      account: ["deleteMany"],
      session: ["deleteMany"],
    };
    const delegates = Object.fromEntries(
      Object.entries(touched).map(([model, methods]) => [
        model,
        Object.fromEntries(
          methods.map((method) => [
            method,
            async (args?: unknown) => {
              calls.push({ model, method, args });
              return method === "findMany" ? [] : { count: 0 };
            },
          ]),
        ),
      ]),
    );
    const client: PrismaClient = prismaDouble({
      ...delegates,
      user: { delete: vi.fn(async () => ({ createdAt: ACCOUNT_CREATED_AT })) },
      userErasure: { create: vi.fn(async (args: { data: unknown }) => args.data) },
      processManagerOutbox: {
        createMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(async () => []),
      },
      $transaction: vi.fn(async (callback: (prisma: PrismaClient) => Promise<unknown>) =>
        callback(client),
      ),
    } as Parameters<typeof prismaDouble>[0]);
    const repository = PrismaGdprUserDataEraseRepository.create({ database: client });

    await repository.eraseUserAndOwnedResources({ ...ERASE, projectIds: ["project_1"] });

    expect(
      calls.filter(
        (call) => call.model === "experimentResultFeedback" && call.method === "deleteMany",
      ),
    ).toEqual([
      {
        model: "experimentResultFeedback",
        method: "deleteMany",
        args: { where: { projectId: { in: ["project_1"] } } },
      },
    ]);
  });

  /** @scenario "An erasure records user's erased fact with the erase" */
  it("appends the erased fact in the erase's transaction, after the user row goes", async () => {
    const { repository, writes, state, outboxRows } = databaseRecording();

    await repository.eraseUserAndOwnedResources(ERASE);

    expect(writes.slice(-3)).toEqual(["user.delete", "userErasure.create", "outbox:user-1:erased"]);
    expect(state.committed).toBe(true);
    expect(JSON.stringify(outboxRows)).toContain('"organizationIds":["org_shared"]');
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
