/**
 * @vitest-environment node
 * Removing a trace asks `traces:delete` before the handler runs; reading its removal state asks
 * `traces:view`. Spec: modules/trace/specs/trace-removal.feature
 */
import { createTrpcRuntime, type TrpcRuntimeAuditEntry } from "@langwatch/api/trpc";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { traceRemovalTrpcTransport } from "../trace-removal.trpc.ts";

type TestContext = { actor: { id: string } };

const SELECTION = { projectId: "project-1", traceIds: ["trace-1"] };

function harness({
  permitted,
  actorId = "user-ben",
}: {
  permitted: readonly string[];
  actorId?: string;
}) {
  const archiveTraces = vi.fn<TraceApi["archiveTraces"]>(async () => ({
    archived: 1,
    eraseAt: null,
  }));
  const requestTraceErasure = vi.fn<TraceApi["requestTraceErasure"]>(async () => ({
    requestId: "traceerasure_1",
    traceCount: 1,
  }));
  const findTracesByUser = vi.fn<TraceApi["findTracesByUser"]>();
  const restoreTraces = vi.fn<TraceApi["restoreTraces"]>(async () => ({ restored: 1 }));
  const audited: TrpcRuntimeAuditEntry[] = [];
  const traceRemovalState = vi.fn<TraceApi["traceRemovalState"]>(async () => ({
    state: "visible",
    removedAt: null,
    removedBy: null,
    eraseAt: null,
    requestId: null,
  }));
  const app = createApiFixture<TraceApi>({
    archiveTraces,
    restoreTraces,
    requestTraceErasure,
    traceRemovalState,
    findTracesByUser,
  });
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => permitted.includes(permission),
      overrides: {
        audit: {
          record: async (entry) => void audited.push(entry),
          redact: ({ args }) => args,
          exempt: () => false,
          organizationOf: async () => "organization-1",
        },
      },
    }),
  }).mount(traceRemovalTrpcTransport, () => app);

  return {
    caller: router.createCaller({ actor: { id: actorId } }),
    archiveTraces,
    requestTraceErasure,
    traceRemovalState,
    findTracesByUser,
    audited,
  };
}

const MEMBER = ["traces:view"];
const ADMIN = ["traces:view", "traces:delete"];

describe("given Ben, a member who may view traces but not remove them", () => {
  describe("when Ben asks to archive a trace", () => {
    /** @scenario A member cannot archive a trace */
    it("is refused as forbidden before anything is archived", async () => {
      const { caller, archiveTraces } = harness({ permitted: MEMBER });

      await expect(caller.archive(SELECTION)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(archiveTraces).not.toHaveBeenCalled();
    });
  });

  describe("when Ben asks to delete a trace forever (GDPR)", () => {
    /** @scenario A member cannot file an erasure request */
    it("is refused as forbidden and no request is filed", async () => {
      const { caller, requestTraceErasure } = harness({ permitted: MEMBER });

      await expect(caller.requestErasure({ ...SELECTION, source: "drawer" })).rejects.toMatchObject(
        { code: "FORBIDDEN" },
      );
      expect(requestTraceErasure).not.toHaveBeenCalled();
    });
  });

  describe("when Ben opens a link to a trace", () => {
    it("reads its removal state with view access alone", async () => {
      const { caller, traceRemovalState } = harness({ permitted: MEMBER });

      await expect(
        caller.removalState({ projectId: "project-1", traceId: "trace-1" }),
      ).resolves.toMatchObject({ state: "visible" });
      expect(traceRemovalState).toHaveBeenCalledWith({
        projectId: "project-1",
        traceId: "trace-1",
      });
    });
  });
});

describe("given Ana, a project admin", () => {
  describe("when Ana archives a trace", () => {
    it("archives it as Ana", async () => {
      const { caller, archiveTraces } = harness({ permitted: ADMIN, actorId: "user-ana" });

      await expect(caller.archive(SELECTION)).resolves.toEqual({ archived: 1, eraseAt: null });
      expect(archiveTraces).toHaveBeenCalledWith({ ...SELECTION, callerUserId: "user-ana" });
    });
  });
});

describe("given Ana archives a trace and restores it", () => {
  /** @scenario Archiving and restoring are recorded in the audit log */
  it("leaves one audit entry for each, naming Ana and the project", async () => {
    const { caller, audited } = harness({ permitted: ADMIN, actorId: "user-ana" });

    await caller.archive(SELECTION);
    await caller.restore(SELECTION);

    expect(audited.map(({ action, userId, projectId }) => ({ action, userId, projectId }))).toEqual(
      [
        { action: "archive", userId: "user-ana", projectId: "project-1" },
        { action: "restore", userId: "user-ana", projectId: "project-1" },
      ],
    );
  });
});

describe("given Ana on Settings, Data deletion", () => {
  /** @scenario An empty user ID cannot be searched */
  it.each(["", "   "])("refuses to find traces by the user ID %j as invalid", async (userId) => {
    const { caller, findTracesByUser } = harness({ permitted: ADMIN, actorId: "user-ana" });

    await expect(
      caller.findTracesByUser({ organizationId: "organization-1", userId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(findTracesByUser).not.toHaveBeenCalled();
  });
});
