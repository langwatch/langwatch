import { createTrpcRuntime } from "@langwatch/api/trpc";
/**
 * @vitest-environment node
 * `langwatchModelsPlayground.run` through the tRPC runtime: models:call asked at the door before
 * the handler, a refused input never reaching the application (ADR-276 decision 1).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import {
  type GatewayApi,
  langwatchModelsPlaygroundTrpc,
  type PlaygroundRunResult,
} from "@langwatch/gateway-contract";
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { langwatchModelsPlaygroundTrpcTransport } from "../langwatch-models-playground.trpc.ts";

type GatewayTrpcTestContext = { actor: { id: string } };

const ANSWERED: PlaygroundRunResult = {
  mode: "pii",
  model: LANGWATCH_PII_MODEL_ID,
  latencyMs: 250,
  costUsd: 0.00001,
  text: "[PERSON]",
  entities: [{ type: "PERSON", start: 0, end: 3 }],
  characters: 3,
};

const PII_RUN = {
  projectId: "project-1",
  model: LANGWATCH_PII_MODEL_ID,
  mode: "pii" as const,
  text: "Ana",
};

function callerFor({ permits }: { permits: (permission: string) => boolean }) {
  const runLangwatchModelsPlayground = vi.fn(async () => ANSWERED);
  const asked: string[] = [];
  const trpc = initTRPC.context<GatewayTrpcTestContext>().create();
  const router = createTrpcRuntime<GatewayTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<GatewayTrpcTestContext>({
      permits: (permission) => {
        asked.push(permission);
        return permits(permission);
      },
    }),
  }).mount(langwatchModelsPlaygroundTrpcTransport, () =>
    createApiFixture<GatewayApi>({ runLangwatchModelsPlayground }),
  );
  return {
    caller: router.createCaller({ actor: { id: "user-1" } }),
    runLangwatchModelsPlayground,
    asked,
  };
}

describe("langwatchModelsPlayground.run", () => {
  describe("given the declaration the Playground screen calls", () => {
    it("is a mutation in the langwatchModelsPlayground namespace", () => {
      expect(langwatchModelsPlaygroundTrpcTransport.namespace).toBe("langwatchModelsPlayground");
      expect(langwatchModelsPlaygroundTrpc.members.run?.kind).toBe("mutation");
    });
  });

  describe("given a member who may run models", () => {
    it("answers the application's run after asking models:call", async () => {
      const { caller, runLangwatchModelsPlayground, asked } = callerFor({ permits: () => true });

      const result = await caller.run(PII_RUN);

      expect(result).toEqual(ANSWERED);
      expect(asked).toEqual(["models:call"]);
      expect(runLangwatchModelsPlayground).toHaveBeenCalledWith(PII_RUN);
    });
  });

  describe("given a viewer, who lacks models:call", () => {
    /** @scenario "A viewer's run is refused before anything runs" */
    it("refuses for permission and never asks the application", async () => {
      const { caller, runLangwatchModelsPlayground } = callerFor({
        permits: (permission) => permission !== "models:call",
      });

      await expect(caller.run(PII_RUN)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(runLangwatchModelsPlayground).not.toHaveBeenCalled();
    });
  });

  describe("given an input the run declaration refuses", () => {
    /** @scenario "A Judge run needs what to check, and a Decision run a question" */
    it.each([
      { mode: "judge", model: LANGWATCH_JUDGE_MODEL_ID },
      { mode: "decision", model: LANGWATCH_DECISION_MODEL_ID },
    ] as const)("refuses a $mode run without its prompt", async ({ mode, model }) => {
      const { caller, runLangwatchModelsPlayground } = callerFor({ permits: () => true });

      await expect(caller.run({ ...PII_RUN, mode, model })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(runLangwatchModelsPlayground).not.toHaveBeenCalled();
    });

    /** @scenario "A run asking a mode its model lacks is refused" */
    it("refuses LangWatch Judge asked for PII", async () => {
      const { caller, runLangwatchModelsPlayground } = callerFor({ permits: () => true });

      await expect(
        caller.run({ ...PII_RUN, model: LANGWATCH_JUDGE_MODEL_ID }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(runLangwatchModelsPlayground).not.toHaveBeenCalled();
    });
  });
});
