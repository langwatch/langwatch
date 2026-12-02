/**
 * @vitest-environment node
 * The evaluate doors answering an event-stream caller, mounted on the evaluation module as a
 * process installs it. Only the outbound langevals call and the peers' stores are stood in.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { createRestRuntime } from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../../app/__tests__/evaluation.fixture.ts";
import { MemoryLangevalsChannel } from "../../channels/memory/memory.langevals.channel.ts";
import { evaluationsLegacyRest } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const RESULT_PREFIX = "event: result\ndata: ";

afterEach(() => vi.restoreAllMocks());

/** The real module, booted on memory stores, with the one outbound channel handed to the test. */
async function bootEvaluation({
  monitor = createApiFixture<MonitorApi>({ findBySlug: async () => [] }),
} = {}) {
  const langevals = MemoryLangevalsChannel.create();
  vi.spyOn(MemoryLangevalsChannel, "create").mockReturnValue(langevals);
  const runtime = await createApp({ role: "api" })
    .withModules([installableEvaluation])
    .withConfig({
      evaluation: { ...EVALUATION_TEST_CONFIG, langevalsEndpoint: "http://langevals.test" },
    })
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({ enabled: false, processStore: InMemoryProcessStore.createForTesting() }),
    )
    .provide({
      authz: createApiFixture<AuthzApi>({
        authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
      }),
      workflow: createApiFixture<WorkflowApi>({ findEvaluatorWorkflows: async () => [] }),
      trace: createApiFixture<TraceApi>(),
      "model-provider": createApiFixture<ModelProviderApi>({
        getExecutionProviders: async () => ({}),
        findResolvedDefault: async () => null,
      }),
      "feature-flag": createApiFixture<FeatureFlagApi>(),
      evaluator: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
      monitor,
      dataset: createApiFixture<DatasetApi>(),
      "instant-eval-judge": createApiFixture<InstantEvalJudgeApi>(),
      analytics: createApiFixture<AnalyticsApi>(),
      project: createApiFixture<ProjectApi>(),
      "data-retention": createApiFixture<DataRetentionApi>({
        getPlatformDefaultRetentionDays: () => 30,
        getResolvedForProject: async () => ({ traces: 365, scenarios: 30, experiments: 30 }),
      }),
    })
    .boot();

  const door = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  }).mount(evaluationsLegacyRest.router(), {
    app: () => runtime.service(EvaluationApi),
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });

  return { runtime, langevals, door };
}

function evaluateStreamed(door: Awaited<ReturnType<typeof bootEvaluation>>["door"]) {
  return door.fetch(
    new Request("http://api.test/api/evaluations/langevals/exact_match/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ data: { output: "hello", expected_output: "hello" }, settings: {} }),
    }),
  );
}

async function resultEvent(response: Response) {
  const text = await response.text();
  expect(text.startsWith(RESULT_PREFIX)).toBe(true);

  return JSON.parse(text.slice(RESULT_PREFIX.length)) as { status: number; body: any };
}

describe("given the evaluation module installed and a caller that asks for an event stream", () => {
  describe("when langevals answers", () => {
    /** @scenario "An evaluate caller behind a proxy can ask for the answer as an event stream" */
    it("streams the JSON answer and its status as one result event", async () => {
      const { runtime, langevals, door } = await bootEvaluation();
      langevals.answerWith(Response.json([{ status: "processed", score: 1, passed: true }]));

      try {
        const response = await evaluateStreamed(door);
        const result = await resultEvent(response);

        expect(response.headers.get("content-type")).toBe("text/event-stream");
        expect(langevals.posts).toHaveLength(1);
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({ status: "processed", passed: true });
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when a peer fails unexpectedly after the stream opened", () => {
    /** @scenario "An evaluate caller behind a proxy can ask for the answer as an event stream" */
    it("writes a 500 into the result event with no internal detail", async () => {
      const { runtime, door } = await bootEvaluation({
        monitor: createApiFixture<MonitorApi>({
          findBySlug: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.7:5432")),
        }),
      });

      try {
        const result = await resultEvent(await evaluateStreamed(door));

        expect(result.status).toBe(500);
        expect(result.body.retryable).toBe(false);
        expect(JSON.stringify(result.body)).not.toContain("10.0.0.7");
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the monitor store is behind the schema after the stream opened", () => {
    it("writes upgrade_in_progress with its retry wait into the result event", async () => {
      const behind = Object.assign(new Error("relation does not exist"), { code: "42P01" });
      const { runtime, door } = await bootEvaluation({
        monitor: createApiFixture<MonitorApi>({ findBySlug: () => Promise.reject(behind) }),
      });

      try {
        const result = await resultEvent(await evaluateStreamed(door));

        expect(result.status).toBe(503);
        expect(result.body).toMatchObject({
          code: "upgrade_in_progress",
          retryable: true,
          retry_after_seconds: 10,
        });
      } finally {
        await runtime.stop();
      }
    });
  });
});
