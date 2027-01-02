/**
 * @vitest-environment node
 * `workflow.getShuttingDownModels` over the real runtime, with the workflow application faked.
 * Spec: modules/model-provider/specs/saved-model-notice.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { type WorkflowBrowserApi, workflowTrpcTransport } from "../workflow.trpc.ts";

type TestContext = { actor: { id: string } };

const found = [{ workflowId: "workflow_refund", models: ["openai/gpt-5.4-nano"] }];

function mount({ permits }: { permits: boolean }) {
  const read: { projectId: string }[] = [];
  const asked: unknown[] = [];
  const workflows = createApiFixture<WorkflowApi>(
    {
      findShuttingDownModels: async (input) => {
        read.push(input);
        return found;
      },
    },
    "WorkflowApi",
  );
  const browser = createApiFixture<WorkflowBrowserApi>({ workflows: () => workflows });
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => {
        asked.push(permission);
        return permits;
      },
    }),
  }).mount(workflowTrpcTransport, () => browser);
  return { read, asked, caller: router.createCaller({ actor: { id: "user_1" } }) };
}

describe("workflow.getShuttingDownModels", () => {
  /** @scenario "Reading the workflows on a model that shuts down asks for the permission to view them" */
  it("answers the workflows of the project it is asked for", async () => {
    const { caller, read, asked } = mount({ permits: true });

    await expect(caller.getShuttingDownModels({ projectId: "project_1" })).resolves.toEqual(found);
    expect(asked).toEqual(["workflows:view"]);
    expect(read).toEqual([{ projectId: "project_1" }]);
  });

  /** @scenario "Reading the workflows on a model that shuts down asks for the permission to view them" */
  it("is refused at the door before anything is read", async () => {
    const { caller, read } = mount({ permits: false });

    await expect(caller.getShuttingDownModels({ projectId: "project_1" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(read).toEqual([]);
  });
});
