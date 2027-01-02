/**
 * @vitest-environment node
 * The online evaluation editor's follow-up procedures over the real runtime: the permission each
 * one is answered behind.
 * @see specs/follow-up-actions.feature
 */
import { bindTrpcMiddlewareContext, createTrpcRuntime } from "@langwatch/api/trpc";
import type { AutomationApi } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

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

describe("given a member who may view automations but not edit them", () => {
  const viewer = (permission: string) => permission === "triggers:view";

  it("is answered the count of the follow-up actions", async () => {
    const caller = mount({ permits: viewer, app: { countFollowUpActions: async () => 2 } });

    expect(await caller.countFollowUpActions(SCOPE)).toEqual({ count: 2 });
  });

  it("is told whether a privacy rule empties the variables", async () => {
    const caller = mount({
      permits: viewer,
      app: {
        getFollowUpPrivacy: async () => ({
          hidesVariables: true,
          hidesInput: false,
          hidesOutput: true,
        }),
      },
    });

    expect(await caller.getFollowUpPrivacy({ projectId: SCOPE.projectId })).toEqual({
      hidesVariables: true,
      hidesInput: false,
      hidesOutput: true,
    });
  });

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

describe("given a query's matches are previewed", () => {
  const INPUT = { projectId: SCOPE.projectId, query: "SELECT TraceId FROM traces WHERE Cost > 1" };
  const EMPTY = {
    status: "ready" as const,
    window: { from: 1, to: 2 },
    traceIds: [],
    hasMore: false,
    hidesText: false,
  };

  /** @scenario "Previewing matches asks for both the automation and the trace permission" */
  it.each(["triggers:view", "traces:view"])("refuses a member with only %s", async (only) => {
    const caller = mount({ permits: (permission) => permission === only, app: {} });

    const error = await refusal(caller.previewQueryMatches(INPUT));

    expect(error.code).toBe("FORBIDDEN");
  });

  it("runs it as the member who asked", async () => {
    const asked: unknown[] = [];
    const caller = mount({
      app: {
        previewTriggerQueryMatches: async (input, member) => {
          asked.push({ input, member });
          return EMPTY;
        },
      },
    });

    expect(await caller.previewQueryMatches(INPUT)).toEqual(EMPTY);
    expect(asked).toEqual([{ input: INPUT, member: { id: "user-1" } }]);
  });
});

describe("given a member who may edit automations but not delete them", () => {
  const editor = (permission: string) =>
    permission === "triggers:view" || permission === "triggers:update";

  /** @scenario "Saving the set asks delete beside update" */
  it("is refused saving the set, since the save removes the actions left out", async () => {
    const caller = mount({ permits: editor, app: {} });

    const error = await refusal(caller.saveFollowUpActions({ ...SCOPE, actions: [] }));

    expect(error.code).toBe("FORBIDDEN");
  });
});
