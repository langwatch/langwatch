/**
 * @vitest-environment node
 * Sample rows for an unsaved online evaluation, asked for through a mounted router.
 * @see modules/evaluation/specs/online-evaluation-sample-rows.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { evaluationTrpcTransport } from "../evaluation.trpc.ts";

type TestContext = { actor: { id: string } };

const MADE = { rows: [{ id: "sample-1", variables: { input: "Where is my order?" } }] };
const INPUT = {
  projectId: "project-1",
  level: "trace" as const,
  variables: ["input"],
  judgedOn: "Answer true if the user is upset.",
  query: "SELECT TraceId, CapturedInput AS input FROM traces",
};

function harness(held: readonly string[]) {
  const make = vi.fn<EvaluationApi["generateOnlineEvaluationSampleRows"]>(async () => MADE);
  const app = createApiFixture<EvaluationApi>({ generateOnlineEvaluationSampleRows: make });
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => held.includes(permission) }),
  }).mount(evaluationTrpcTransport, () => app);
  return { caller: router.createCaller({ actor: { id: "member-1" } }), make };
}

describe("given a member who asks for sample data", () => {
  /** @scenario "Making sample data needs managing evaluations and counts as spending" */
  it("makes the rows with evaluations:manage, and refuses a member without it", async () => {
    const allowed = harness(["evaluations:manage"]);
    await expect(allowed.caller.generateOnlineEvaluationSampleRows(INPUT)).resolves.toEqual(MADE);
    expect(allowed.make).toHaveBeenCalledExactlyOnceWith(INPUT);

    const refused = harness(["evaluations:view", "traces:view"]);
    await expect(refused.caller.generateOnlineEvaluationSampleRows(INPUT)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(refused.make).not.toHaveBeenCalled();
  });
});
