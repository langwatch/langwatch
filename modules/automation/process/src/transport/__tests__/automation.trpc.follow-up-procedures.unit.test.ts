/**
 * @vitest-environment node
 * The online evaluation editor's follow-up procedures over the real runtime: the count over the
 * memory trigger table, and the permission each one is answered behind.
 * @see specs/follow-up-actions.feature
 */
import { bindTrpcMiddlewareContext, createTrpcRuntime } from "@langwatch/api/trpc";
import type { AutomationApi } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import { automationCallerEmailContext, automationTrpcTransport } from "../automation.trpc.ts";
import type { AutomationTrpcTestContext } from "./automation.trpc.harness.ts";

const SCOPE = { projectId: "project-1", monitorId: "mon-1" };

function mount({
  app,
  permits = () => true,
}: {
  app: Partial<AutomationApi>;
  permits?: (permission: string) => boolean;
}) {
  const trpc = initTRPC.context<AutomationTrpcTestContext>().create();
  const router = createTrpcRuntime<AutomationTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<AutomationTrpcTestContext>({ permits }),
  }).mount(automationTrpcTransport, () => createApiFixture<AutomationApi>(app), {
    middlewareContext: [bindTrpcMiddlewareContext(automationCallerEmailContext, () => null)],
  });
  return router.createCaller({ actor: { id: "user-1" } });
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error("the call was not refused");
}

describe("Feature: an evaluation's follow-up actions are counted", () => {
  /** @scenario "The follow-up actions of a monitor are counted" */
  it("counts the live follow-up actions of the monitor", async () => {
    const triggers = MemoryTriggerRepository.create(MemoryAutomationStore.create());
    const seed = (id: string) =>
      triggers.create({
        id,
        projectId: SCOPE.projectId,
        name: id,
        action: "SEND_EMAIL",
        actionParams: {},
        monitorId: SCOPE.monitorId,
      });
    await seed("a");
    await seed("b");
    await seed("gone");
    await triggers.update({ id: "gone", projectId: SCOPE.projectId, deleted: true });
    const caller = mount({
      app: {
        countFollowUpActions: async (input) => (await triggers.findByMonitorId(input)).length,
      },
    });

    expect(await caller.countFollowUpActions(SCOPE)).toEqual({ count: 2 });
  });
});

describe("given a member who may view automations but not edit them", () => {
  const viewer = (permission: string) => permission === "triggers:view";

  it("describes a query and lists the follow-up actions", async () => {
    const caller = mount({
      permits: viewer,
      app: {
        describeTriggerQuery: async () => ({
          valid: false,
          issues: [{ code: "unavailable", message: "off" }],
        }),
        findFollowUpActions: async () => [],
      },
    });

    expect(
      await caller.describeQuery({ projectId: SCOPE.projectId, query: "SELECT 1" }),
    ).toMatchObject({ valid: false });
    expect(await caller.findFollowUpActions(SCOPE)).toEqual([]);
  });

  it("is refused saving the set", async () => {
    const caller = mount({ permits: viewer, app: {} });

    const error = await refusal(caller.saveFollowUpActions({ ...SCOPE, actions: [] }));

    expect(error.code).toBe("FORBIDDEN");
  });
});
