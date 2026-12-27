/**
 * @vitest-environment node
 * Who may read an evaluator's corrections, called through a mounted router.
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import {
  type EvaluationReviewBrowserApi,
  evaluationReviewTrpcTransport,
} from "../evaluation-review.trpc.ts";

type TestContext = { actor: { id: string } };

const ASKED = { projectId: "project-1", evaluatorId: "evaluator-1" };

function harness(held: readonly string[]) {
  const getCorrections = vi.fn(async () => ({ examples: [], hasMore: false }));
  const app = createApiFixture<EvaluationReviewBrowserApi>({
    correctionLists: () => ({ getCorrections }),
  });
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => held.includes(permission) }),
  }).mount(evaluationReviewTrpcTransport, () => app);
  return { caller: router.createCaller({ actor: { id: "member-1" } }), getCorrections };
}

const NEEDED = ["evaluations:update", "traces:view", "annotations:view"];

describe("given a member who picks examples from an evaluator's corrections", () => {
  /** @scenario "The corrections are listed for a member who may read annotations" */
  it("answers a member who may change evaluators and read traces and annotations", async () => {
    const { caller, getCorrections } = harness(NEEDED);

    await expect(caller.getCorrections(ASKED)).resolves.toEqual({ examples: [], hasMore: false });
    expect(getCorrections).toHaveBeenCalledExactlyOnceWith(ASKED, { id: "member-1" });
  });

  /** @scenario "The corrections are listed for a member who may read annotations" */
  it.each(NEEDED)("refuses a member without %s", async (missing) => {
    const { caller, getCorrections } = harness(NEEDED.filter((one) => one !== missing));

    await expect(caller.getCorrections(ASKED)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getCorrections).not.toHaveBeenCalled();
  });
});
