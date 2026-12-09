/**
 * A Studio evaluation's Stop cancels its rows wherever it lands: two API replicas share one
 * store, as two pods share Redis, and the engine is a stubbed fetch.
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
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
  };
  const secrets = new ScopedSecrets(async (_handle, build) => build(undefined));
  return WorkflowModule.create({
    dependencies: {
      modelProviders: createApiFixture<ModelProviderApi>(
        { getForProject: async () => ({}) },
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
      bound: { spend: createApiFixture<GatewayApi>() },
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

describe("given an evaluation streaming through one API replica", () => {
  describe("when its Stop is posted through another API replica", () => {
    /** @scenario "Stop cancels the rows on the engine that runs them, wherever it lands" */
    it("closes the owning replica's request to the engine, which cancels the rows", async () => {
      const shared = MemoryWorkflowRepositories.create();
      const streaming = await apiReplica(shared);
      const other = await apiReplica(shared);

      const run = streaming.postStudioEvent({
        projectId: "project_1",
        event: evaluate("run_1"),
        onEvent: () => void 0,
      });
      await other.postStudioEvent({
        projectId: "project_1",
        event: stop("run_1"),
        onEvent: () => void 0,
      });

      await vi.waitFor(() => expect(running.closedRuns).toEqual(["run_1"]), { timeout: 3000 });
      await run;
    });
  });

  describe("when a Stop names another project's run with the same id", () => {
    it("leaves the evaluation running", async () => {
      const shared = MemoryWorkflowRepositories.create();
      const streaming = await apiReplica(shared);
      const other = await apiReplica(shared);

      void streaming.postStudioEvent({
        projectId: "project_1",
        event: evaluate("run_1"),
        onEvent: () => void 0,
      });
      await other.postStudioEvent({
        projectId: "project_2",
        event: stop("run_1"),
        onEvent: () => void 0,
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));

      expect(running.closedRuns).toEqual([]);
      await streaming.postStudioEvent({
        projectId: "project_1",
        event: stop("run_1"),
        onEvent: () => void 0,
      });
    });
  });
});
