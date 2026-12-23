import { describe, expect, it, vi } from "vitest";

import { PrismaAuditLogRepository } from "../prisma.audit-log.repository.ts";

describe("audit entity history", () => {
  it("scopes every argument match to the project and action family, newest first", async () => {
    const entries = [
      {
        id: "audit-1",
        userId: null,
        action: "agents.copy",
        createdAt: new Date(0),
        args: { newAgentId: "agent-1" },
      },
    ];
    const findMany = vi.fn(async () => entries);
    const repository = PrismaAuditLogRepository.create({
      prisma: { auditLog: { create: vi.fn(), findMany } } as never,
    });

    await expect(
      repository.findEntityHistory({
        projectId: "project-1",
        actionPrefix: "agents.",
        entityId: "agent-1",
        argumentNames: ["id", "agentId", "newAgentId"],
        limit: 100,
      }),
    ).resolves.toEqual(entries);

    expect(findMany).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        action: { startsWith: "agents." },
        OR: [
          { args: { path: ["id"], equals: "agent-1" } },
          { args: { path: ["agentId"], equals: "agent-1" } },
          { args: { path: ["newAgentId"], equals: "agent-1" } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, userId: true, action: true, createdAt: true, args: true },
    });
  });
});

describe("audit entity history narrowed to what succeeded, targets included", () => {
  /** @scenario "An entity's history can add the rows about it and leave out what failed" */
  it("matches the row's target beside its arguments, and only rows with no error", async () => {
    const findMany = vi.fn(async () => []);
    await PrismaAuditLogRepository.create({
      prisma: { auditLog: { create: vi.fn(), findMany } } as never,
    }).findEntityHistory({
      projectId: "project-1",
      actionPrefix: "automation.",
      entityId: "trigger-1",
      argumentNames: ["triggerId"],
      limit: 100,
      includesTarget: true,
      succeededOnly: true,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: "project-1",
          action: { startsWith: "automation." },
          OR: [{ args: { path: ["triggerId"], equals: "trigger-1" } }, { targetId: "trigger-1" }],
          error: null,
        },
      }),
    );
  });
});

describe("audit history of a whole project", () => {
  /** @scenario "A project's history can leave out what some people did" */
  it("names no entity, and keeps the rows that name nobody", async () => {
    const findMany = vi.fn(async () => []);
    await PrismaAuditLogRepository.create({
      prisma: { auditLog: { create: vi.fn(), findMany } } as never,
    }).findEntityHistory({
      projectId: "project-1",
      actionPrefix: "automation.",
      argumentNames: [],
      exceptUserIds: ["user-1"],
      limit: 100,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: "project-1",
          action: { startsWith: "automation." },
          AND: [{ OR: [{ userId: null }, { userId: { notIn: ["user-1"] } }] }],
        },
      }),
    );
  });
});

describe("an audit trail by target kind", () => {
  it("reads only that kind, newest first, up to the limit", async () => {
    const entries = [
      {
        id: "audit-1",
        createdAt: new Date(0),
        action: "ops.scheduler.run_now",
        targetId: "schedule-1",
        projectId: "project-1",
        userId: "user-1",
        metadata: { slot: null },
      },
    ];
    const findMany = vi.fn(async () => entries);
    const repository = PrismaAuditLogRepository.create({
      prisma: { auditLog: { create: vi.fn(), findMany } } as never,
    });

    await expect(
      repository.findByTargetKind({ targetKind: "scheduled_job", limit: 20 }),
    ).resolves.toEqual(entries);

    expect(findMany).toHaveBeenCalledWith({
      where: { targetKind: "scheduled_job" },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        createdAt: true,
        action: true,
        targetId: true,
        projectId: true,
        userId: true,
        metadata: true,
      },
    });
  });
});
