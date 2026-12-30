/**
 * A Studio evaluation's Stop cancels its rows wherever it lands: two API replicas share one
 * store, as two pods share Redis, and the engine is a stubbed fetch.
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { parseStudioWorkflow, type StudioClientEvent } from "@langwatch/workflow-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpWorkflowChannels } from "../../channels/http/http.workflow.channels.ts";
import { MemoryWorkflowRepositories } from "../../repositories/memory/memory.workflow.repositories.ts";
import type { WorkflowRepositories } from "../../repositories/workflow-repositories.registry.ts";
import { WorkflowModule } from "../workflow.app.ts";

async function apiReplica(repositories: WorkflowRepositories): Promise<WorkflowModule> {
  const config = {
    nlpServiceUrl: "http://engine.test:5561",
    stagingThresholdBytes: void 0,
    stagingTtlSeconds: 600,
    relayTurnCeilingMs: void 0,
    publicBaseUrl: void 0,
    nlpCodeBlockTimeoutSeconds: void 0,
    isSaas: false,
    blockLocalHttpCalls: false,
    allowedProxyHosts: [],
    deploymentEnvironment: "local",
    privateEndpointsVerifyKey: void 0,
  };
  const secrets = new ScopedSecrets(async (_handle, build) => build(undefined));
  return WorkflowModule.create({
    dependencies: {
      modelProviders: createApiFixture<ModelProviderApi>(
        { getForProject: async () => ({}), privateEndpointsHeadersForProject: async () => ({}) },
        "ModelProviderApi",
      ),
      agents: createApiFixture<AgentApi>({}, "AgentApi"),
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      apiKeys: createApiFixture<ApiKeyApi>({}, "ApiKeyApi"),
      datasets: createApiFixture<DatasetApi>({}, "DatasetApi"),
      secrets: createApiFixture<SecretApi>({}, "SecretApi"),
    },
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets,
    channels: await HttpWorkflowChannels.create({
      config,
      secrets,
      bound: {
        spend: createApiFixture<GatewayApi>(),
        evaluators: createApiFixture<EvaluatorApi>(),
      },
    }),
    repositories,
  });
}

const workflow = parseStudioWorkflow({
  workflow_id: "wf-1",
  spec_version: "1.4",
  name: "slow rows",
  icon: "x",
  description: "x",
  version: "1.0",
  nodes: [],
  edges: [],
  state: {},
});

const evaluate = (runId: string): StudioClientEvent => ({
  type: "execute_evaluation",
  payload: { run_id: runId, workflow, workflow_version_id: "v1", evaluate_on: "full" },
});

const stop = (runId: string): StudioClientEvent => ({
  type: "stop_evaluation_execution",
  payload: { run_id: runId, workflow },
});

const encoder = new TextEncoder();
const frame = (body: unknown) => encoder.encode(`data: ${JSON.stringify(body)}\n\n`);

/** One engine replica per request: an evaluation streams until its request is closed. */
function engine() {
  const closedRuns: string[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
    const event = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as StudioClientEvent;
    if (event.type !== "execute_evaluation") {
      return new Response(new Blob([frame({ type: "done" })]).stream());
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frame({ type: "is_alive_response" }));
      },
      cancel() {
        closedRuns.push(event.payload.run_id);
      },
    });
    return new Response(body);
  });
  return { fetchMock, closedRuns };
}

let running: ReturnType<typeof engine>;

beforeEach(() => {
  running = engine();
  vi.stubGlobal("fetch", running.fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** An evaluation started on a replica, and the moment its first frame arrived. */
function startEvaluation(input: { replica: WorkflowModule; isAborted?: () => Promise<boolean> }): {
  run: Promise<void>;
  streaming: Promise<void>;
} {
  let streamed: () => void = () => void 0;
  const streaming = new Promise<void>((resolve) => {
    streamed = resolve;
  });
  const run = input.replica.postStudioEvent({
    projectId: "project_1",
    event: evaluate("run_1"),
    onEvent: () => streamed(),
    ...(input.isAborted ? { isAborted: input.isAborted } : {}),
  });
  return { run, streaming };
}

const stopThrough = (replica: WorkflowModule, projectId: string) =>
  replica.postStudioEvent({ projectId, event: stop("run_1"), onEvent: () => void 0 });

describe("given an evaluation streaming through one API replica", () => {
  describe("when its Stop is posted through another API replica", () => {
    /** @scenario "Stop cancels the rows on the engine that runs them, wherever it lands" */
    it("closes the owning replica's request to the engine, which cancels the rows", async () => {
      const shared = MemoryWorkflowRepositories.create();
      const evaluation = startEvaluation({ replica: await apiReplica(shared) });
      await evaluation.streaming;

      await stopThrough(await apiReplica(shared), "project_1");

      await vi.waitFor(() => expect(running.closedRuns).toEqual(["run_1"]), { timeout: 3000 });
      await evaluation.run;
    });
  });

  describe("when the caller watches a stop of its own as well", () => {
    it("still closes the request on a Stop posted through another API replica", async () => {
      const shared = MemoryWorkflowRepositories.create();
      const evaluation = startEvaluation({
        replica: await apiReplica(shared),
        isAborted: async () => false,
      });
      await evaluation.streaming;

      await stopThrough(await apiReplica(shared), "project_1");

      await vi.waitFor(() => expect(running.closedRuns).toEqual(["run_1"]), { timeout: 3000 });
      await evaluation.run;
    });
  });

  describe("when a Stop names another project's run with the same id", () => {
    it("leaves the evaluation running", async () => {
      const shared = MemoryWorkflowRepositories.create();
      const streamingReplica = await apiReplica(shared);
      const evaluation = startEvaluation({ replica: streamingReplica });
      await evaluation.streaming;

      await stopThrough(await apiReplica(shared), "project_2");
      await new Promise((resolve) => setTimeout(resolve, 1500));

      expect(running.closedRuns).toEqual([]);
      await stopThrough(streamingReplica, "project_1");
      await evaluation.run;
    });
  });
});
