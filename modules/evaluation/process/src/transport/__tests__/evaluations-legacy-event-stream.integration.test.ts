/**
 * @vitest-environment node
 * The evaluate doors answering an event-stream caller, mounted on the evaluation module as a
 * process installs it. Only the outbound langevals call and the peers' stores are stood in.
 */
import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import {
  installTestTracing,
  type InstalledTestTracing,
} from "@langwatch/observability/trace/testing";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { type Span, type SpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../../app/__tests__/evaluation.fixture.ts";
import { MemoryLangevalsChannel } from "../../channels/memory/memory.langevals.channel.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const RESULT_PREFIX = "event: result\ndata: ";

const started: Span[] = [];
const recordStarts: SpanProcessor = {
  onStart: (span) => void started.push(span),
  onEnd: () => undefined,
  forceFlush: async () => undefined,
  shutdown: async () => undefined,
};
let tracing: InstalledTestTracing;

/** A real tracer provider, so the request span the api opens is the one the envelope names. */
beforeEach(() => {
  started.length = 0;
  tracing = installTestTracing({
    provider: new TracerProvider({ spanProcessors: [recordStarts] }),
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await tracing.uninstall();
});

/** The ids of the request span the api opened for the call. */
function requestSpanIds() {
  const span = started.find((candidate) => !candidate.parentSpanContext);
  if (!span) throw new Error("the api opened no request span");

  return { traceId: span.spanContext().traceId, spanId: span.spanContext().spanId };
}

/** The real module, booted on memory stores, with the one outbound channel handed to the test. */
async function bootEvaluation({
  monitor = createApiFixture<MonitorApi>({ findBySlug: async () => [] }),
} = {}) {
  const langevals = MemoryLangevalsChannel.create();
  vi.spyOn(MemoryLangevalsChannel, "create").mockReturnValue(langevals);
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: [installableEvaluation],
    config: {
      evaluation: { ...EVALUATION_TEST_CONFIG, langevalsEndpoint: "http://langevals.test" },
    },
    stores: memoryStores(),
    peers: [
      testPeer({
        token: AuthzApi,
        instance: createApiFixture<AuthzApi>({
          authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
        }),
      }),
      testPeer({
        token: WorkflowApi,
        instance: createApiFixture<WorkflowApi>({ findEvaluatorWorkflows: async () => [] }),
      }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({
        token: ModelProviderApi,
        instance: createApiFixture<ModelProviderApi>({
          getExecutionProviders: async () => ({}),
          findResolvedDefault: async () => null,
        }),
      }),
      testPeer({ token: FeatureFlagApi, instance: createApiFixture<FeatureFlagApi>() }),
      testPeer({
        token: EvaluatorApi,
        instance: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
      }),
      testPeer({ token: MonitorApi, instance: monitor }),
      testPeer({ token: DatasetApi, instance: createApiFixture<DatasetApi>() }),
      testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
      testPeer({
        token: InstantEvalJudgeApi,
        instance: createApiFixture<InstantEvalJudgeApi>(),
      }),
      testPeer({ token: AnalyticsApi, instance: createApiFixture<AnalyticsApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          getPlatformDefaultRetentionDays: () => 30,
          getResolvedForProject: async () => ({ traces: 365, scenarios: 30, experiments: 30 }),
        }),
      }),
    ],
  });

  // The queue the verdict is reported on: bootInstalledProcess opens no event pipeline.
  const installed = runtime.service(EvaluationApi);
  const evaluation = new Proxy(installed, {
    get: (target, key, receiver) =>
      key === "reportEvaluation" ? async () => undefined : Reflect.get(target, key, receiver),
  });

  const door = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authorize: () => ({ permitted: true }) as never,
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  }).mount(evaluationsLegacyRest.router(), {
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    app: () => evaluation,
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });

  return { runtime, langevals, door };
}

function evaluateStreamed(door: Awaited<ReturnType<typeof bootEvaluation>>["door"]) {
  return door.fetch(
    new Request("http://api.test/api/evaluations/ragas/bleu_score/evaluate", {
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
        expect(result.body).toMatchObject({
          code: "internal_error",
          retryable: false,
        });
        const { traceId, spanId } = requestSpanIds();
        expect(result.body.trace_id).toBe(traceId);
        expect(result.body.span_id).toBe(spanId);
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
          meta: { retryAfterMs: 10_000 },
        });
        expect(result.body.trace_id).toBe(requestSpanIds().traceId);
      } finally {
        await runtime.stop();
      }
    });
  });
});
