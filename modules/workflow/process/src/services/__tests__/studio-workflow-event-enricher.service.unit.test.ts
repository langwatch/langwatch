import { AgentNotFoundError, agentOverviewSchema, type AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi, MintRunKeyInput } from "@langwatch/api-key-contract";
import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  LlmModelNotSetError,
  WorkflowModelProviderUnavailableError,
  studioClientEventSchema,
  type StudioClientEvent,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  type WorkflowLlmParameters,
  type WorkflowProjectEnvironment,
  type WorkflowLlmParameterResolution,
  type WorkflowRunEnvironment,
} from "../../app/workflow.app.ts";
import { StudioWorkflowEventEnricherService } from "../studio-workflow-event-enricher.service.ts";

const projectId = "project-123";

class FakeProjectEnvironment implements WorkflowProjectEnvironment {
  readonly projectIds: string[] = [];

  constructor(private readonly secrets: Record<string, string> = { OPENAI_API_KEY: "sk-abc123" }) {}

  async get(input: { projectId: string }): Promise<WorkflowRunEnvironment> {
    this.projectIds.push(input.projectId);
    return { secrets: this.secrets };
  }
}

const DISPATCH_FLOOR_MS = 960_000;

class FakeRunKeys {
  readonly calls: MintRunKeyInput[] = [];

  async mintRunKey(input: MintRunKeyInput): Promise<string> {
    this.calls.push(input);

    return input.userId ? "minted-run-key" : "ownerless-run-key";
  }
}

class FakeLlmParameters implements WorkflowLlmParameters {
  readonly calls: { projectId: string; models: readonly string[] }[] = [];

  constructor(private readonly resolution: Partial<WorkflowLlmParameterResolution> = {}) {}

  async resolve(input: { projectId: string; models: readonly string[] }) {
    this.calls.push(input);
    return input.models.map((model) => ({
      model,
      provider: model.split("/")[0]!,
      configured: true,
      enabled: true,
      litellmParams: { model },
      ...this.resolution,
    }));
  }
}

const event = (nodes: unknown[] = []): StudioClientEvent =>
  studioClientEventSchema.parse({
    type: "execute_component",
    payload: {
      trace_id: "trace-1",
      workflow: {
        spec_version: "1.5",
        workflow_id: "workflow-1",
        name: "Test Workflow",
        icon: "test",
        description: "test",
        version: "1.0",
        nodes,
        edges: [],
        state: { execution: { status: "idle" } },
      },
      node_id: "node-1",
      inputs: {},
    },
  });

const llmNode = (value: unknown) => ({
  id: "llm_call",
  type: "signature",
  position: { x: 0, y: 0 },
  data: {
    name: "LLM Call",
    parameters: [{ identifier: "llm", type: "llm", value }],
  },
});

const storedHttpAgent = agentOverviewSchema.parse({
  id: "agent-1",
  projectId,
  name: "Stored agent",
  type: "http",
  config: {
    url: "https://agent.example/chat",
    method: "POST",
    headers: [{ key: "x-tenant-key", value: "stored-tenant" }],
    auth: { type: "bearer", token: "stored-token" },
  },
  workflowId: null,
  copiedFromAgentId: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  inputFields: [],
  outputFields: [],
  fieldsResolved: true,
  environment: null,
  ownerUserId: null,
  hostLabel: null,
  lastSeenAt: null,
  parameters: [],
  owner: null,
  status: "offline",
  instances: [],
  selectable: true,
  notSelectableReason: null,
});

const fakeAgents = (
  agents: Record<string, typeof storedHttpAgent> = { "agent-1": storedHttpAgent },
): Pick<AgentApi, "getById"> => ({
  getById: async ({ id, projectId: agentProjectId }) => {
    const agent = agents[id];
    if (!agent) throw new AgentNotFoundError(id, agentProjectId);

    return agent;
  },
});

const createEnricher = (
  resolution: Partial<WorkflowLlmParameterResolution> = {},
  projectEnvironment = new FakeProjectEnvironment(),
  llmParameters = new FakeLlmParameters(resolution),
  agents = fakeAgents(),
  runKeys = new FakeRunKeys(),
) =>
  StudioWorkflowEventEnricherService.create({
    projectEnvironment,
    llmParameters,
    agents,
    runKeys,
    dispatchKeyFloorMs: DISPATCH_FLOOR_MS,
  });

const httpAgentNode = (
  parameters: { identifier: string; value: unknown }[],
  url = "https://agent.example/chat",
) => ({
  id: "http_agent",
  type: "agent",
  position: { x: 0, y: 0 },
  data: {
    name: "HTTP agent",
    agent: "agents/agent-1",
    parameters: [
      { identifier: "agent_type", type: "str", value: "http" },
      { identifier: "url", type: "str", value: url },
      ...parameters,
    ].map((parameter) => ({ type: "str", ...parameter })),
  },
});

describe("StudioWorkflowEventEnricherService", () => {
  it("returns non-workflow events unchanged without reading dependencies", async () => {
    const projectEnvironment = new FakeProjectEnvironment();
    const llmParameters = new FakeLlmParameters();
    const enricher = createEnricher({}, projectEnvironment, llmParameters);
    const input = studioClientEventSchema.parse({ type: "is_alive", payload: {} });

    const result = await enricher.enrich({ event: input, projectId });

    expect(result).toBe(input);
    expect(projectEnvironment.projectIds).toEqual([]);
    expect(llmParameters.calls).toEqual([]);
  });

  it("adds a minted run key and the decrypted secrets", async () => {
    const result = await createEnricher().enrich({ event: event(), projectId });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(result.payload.workflow).toMatchObject({
      api_key: "ownerless-run-key",
      project_id: projectId,
      secrets: { OPENAI_API_KEY: "sk-abc123" },
    });
  });

  /** @scenario "A workflow run calls LangWatch with a key minted for that run, never the project key" */
  it("puts a key minted for the starter in the run, not the project key", async () => {
    const runKeys = new FakeRunKeys();
    const result = await createEnricher({}, undefined, undefined, undefined, runKeys).enrich({
      event: event(),
      projectId,
      principal: { userId: "user-1" },
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(result.payload.workflow).toMatchObject({ api_key: "minted-run-key" });
    expect(runKeys.calls).toEqual([
      {
        userId: "user-1",
        projectId,
        permissions: ["traces:create"],
        minRemainingMs: DISPATCH_FLOOR_MS,
      },
    ]);
  });

  /** @scenario "A run started with a personal access token holds no more than that token" */
  it("names the key the starter called with, so the run's key holds no more than it", async () => {
    const runKeys = new FakeRunKeys();
    await createEnricher({}, undefined, undefined, undefined, runKeys).enrich({
      event: event(),
      projectId,
      principal: { userId: "user-1", callerApiKeyId: "pat-1" },
    });

    expect(runKeys.calls[0]).toMatchObject({ userId: "user-1", callerApiKeyId: "pat-1" });
  });

  /** @scenario "A workflow run calls LangWatch with a key minted for that run, never the project key" */
  it("asks for evaluations only when the graph has an evaluator node", async () => {
    const runKeys = new FakeRunKeys();
    const evaluatorNode = { id: "eval", type: "evaluator", position: { x: 0, y: 0 }, data: {} };
    await createEnricher({}, undefined, undefined, undefined, runKeys).enrich({
      event: studioClientEventSchema.parse({
        type: "execute_flow",
        payload: {
          trace_id: "trace-1",
          workflow: {
            spec_version: "1.5",
            workflow_id: "workflow-1",
            name: "Test Workflow",
            icon: "test",
            description: "test",
            version: "1.0",
            nodes: [evaluatorNode],
            edges: [],
            state: { execution: { status: "idle" } },
          },
          inputs: [{}],
        },
      }),
      projectId,
      principal: { userId: "user-1" },
    });

    expect(runKeys.calls[0]?.permissions).toEqual(["traces:create", "evaluations:manage"]);
  });

  /** @scenario "A run nobody started calls LangWatch with a project key holding only what it needs" */
  it("mints an ownerless key for a run that names nobody, never the project key", async () => {
    const runKeys = new FakeRunKeys();
    const result = await createEnricher({}, undefined, undefined, undefined, runKeys).enrich({
      event: event(),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(result.payload.workflow).toMatchObject({ api_key: "ownerless-run-key" });
    expect(runKeys.calls).toEqual([
      {
        userId: null,
        projectId,
        permissions: ["traces:create"],
        minRemainingMs: DISPATCH_FLOOR_MS,
      },
    ]);
  });

  it("keeps empty project secrets", async () => {
    const result = await createEnricher({}, new FakeProjectEnvironment({})).enrich({
      event: event(),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(result.payload.workflow.secrets).toEqual({});
  });

  it("uses the requested project when loading multiple secrets", async () => {
    const projectEnvironment = new FakeProjectEnvironment({
      OPENAI_API_KEY: "sk-abc123",
      ANTHROPIC_API_KEY: "sk-def456",
    });
    const result = await createEnricher({}, projectEnvironment).enrich({
      event: event(),
      projectId: "project-456",
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(projectEnvironment.projectIds).toEqual(["project-456"]);
    expect(result.payload.workflow.secrets).toEqual({
      OPENAI_API_KEY: "sk-abc123",
      ANTHROPIC_API_KEY: "sk-def456",
    });
  });

  it("normalizes a node-owned LLM config and adds LiteLLM parameters", async () => {
    const result = await createEnricher().enrich({
      event: event([llmNode({ model: "openai/gpt-5-mini", maxTokens: 64 })]),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    const node = result.payload.workflow.nodes[0];
    if (!node) throw new Error("expected LLM node");
    expect(node.data.parameters?.[0]?.value).toMatchObject({
      model: "openai/gpt-5-mini",
      max_tokens: 64,
      litellm_params: { model: "openai/gpt-5-mini" },
    });
  });

  /** @scenario Running a workflow with a modelless LLM node is rejected as a fixable problem */
  it("rejects a node-owned LLM config without a model and names the node", async () => {
    await expect(
      createEnricher().enrich({ event: event([llmNode(undefined)]), projectId }),
    ).rejects.toThrow(LlmModelNotSetError);
    await expect(
      createEnricher().enrich({ event: event([llmNode(undefined)]), projectId }),
    ).rejects.toThrow('LLM node "LLM Call" has no model selected');
  });

  it("rejects a node-owned LLM config with an empty model", async () => {
    await expect(
      createEnricher().enrich({ event: event([llmNode({ model: "" })]), projectId }),
    ).rejects.toThrow('LLM node "LLM Call" has no model selected');
  });

  it("refuses a provider the project has not set up as a fixable problem naming it", async () => {
    const enriching = createEnricher({ configured: false }).enrich({
      event: event([llmNode({ model: "openai/gpt-5-mini" })]),
      projectId,
    });
    await expect(enriching).rejects.toThrow(WorkflowModelProviderUnavailableError);
    await expect(enriching).rejects.toThrow("Model provider not configured: openai");
  });

  it("refuses a switched-off provider as a fixable problem naming it", async () => {
    await expect(
      createEnricher({ enabled: false }).enrich({
        event: event([llmNode({ model: "openai/gpt-5-mini" })]),
        projectId,
      }),
    ).rejects.toMatchObject({
      code: "workflow_model_provider_unavailable",
      httpStatus: 422,
      message: "openai model provider is disabled, go to settings to enable it",
    });
  });

  /** @scenario A run fills a saved HTTP agent's blank credentials from the agent */
  it("fills a saved HTTP agent node's blank credentials from the stored agent", async () => {
    const result = await createEnricher().enrich({
      event: event([
        httpAgentNode([
          { identifier: "auth_type", value: "bearer" },
          { identifier: "auth_token", value: "" },
          { identifier: "headers", value: { "x-tenant-key": "", "x-own": "own-value" } },
        ]),
      ]),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    const parameters = result.payload.workflow.nodes[0]?.data.parameters ?? [];
    expect(parameters.find(({ identifier }) => identifier === "auth_token")?.value).toBe(
      "stored-token",
    );
    expect(parameters.find(({ identifier }) => identifier === "headers")?.value).toEqual({
      "x-tenant-key": "stored-tenant",
      "x-own": "own-value",
    });
  });

  /** @scenario A run fills a saved HTTP agent's blank credentials from the agent */
  it("keeps a credential the node already carries", async () => {
    const result = await createEnricher().enrich({
      event: event([
        httpAgentNode([
          { identifier: "auth_type", value: "bearer" },
          { identifier: "auth_token", value: "node-token" },
        ]),
      ]),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    const parameters = result.payload.workflow.nodes[0]?.data.parameters ?? [];
    expect(parameters.find(({ identifier }) => identifier === "auth_token")?.value).toBe(
      "node-token",
    );
  });

  /** @scenario A run fills a saved HTTP agent's credentials only at the agent's saved address */
  it("fills nothing on a node that calls another address than the agent's", async () => {
    const result = await createEnricher().enrich({
      event: event([
        httpAgentNode(
          [
            { identifier: "auth_type", value: "bearer" },
            { identifier: "auth_token", value: "" },
          ],
          "https://elsewhere.example/chat",
        ),
      ]),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(JSON.stringify(result.payload.workflow.nodes)).not.toContain("stored-token");
  });

  /** @scenario A run whose saved HTTP agent no longer exists leaves the node as it is */
  it("leaves the node blank when the saved agent is gone", async () => {
    const result = await createEnricher({}, undefined, undefined, fakeAgents({})).enrich({
      event: event([
        httpAgentNode([
          { identifier: "auth_type", value: "bearer" },
          { identifier: "auth_token", value: "" },
        ]),
      ]),
      projectId,
    });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    const parameters = result.payload.workflow.nodes[0]?.data.parameters ?? [];
    expect(parameters.find(({ identifier }) => identifier === "auth_token")?.value).toBe("");
  });
});

describe("StudioWorkflowEventEnricherService run key whose grants have not landed", () => {
  /** Mint attempts answer each failure in turn, then the token. */
  const clockedEnricher = (failures: readonly Error[]) => {
    const clock = { nowMs: 0, waits: [] as number[], mints: 0 };
    const runKeys = createApiFixture<ApiKeyApi>({
      mintRunKey: async () => {
        const failure = failures[clock.mints];
        clock.mints += 1;
        if (failure) throw failure;

        return "minted-run-key";
      },
    });
    const enricher = StudioWorkflowEventEnricherService.create({
      projectEnvironment: new FakeProjectEnvironment(),
      llmParameters: new FakeLlmParameters(),
      agents: fakeAgents(),
      runKeys,
      dispatchKeyFloorMs: DISPATCH_FLOOR_MS,
      now: () => clock.nowMs,
      sleep: async (ms) => {
        clock.waits.push(ms);
        clock.nowMs += ms;
      },
    });

    return { enricher, clock };
  };

  const pending = (retryAfterMs?: number) =>
    new AuthzGrantNotConfirmedError({
      retryable: true,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });

  /** @scenario "A run waits out a run key whose grants have not landed yet" */
  it("mints again after the wait the error asks for, until the grants land", async () => {
    const { enricher, clock } = clockedEnricher([pending(), pending(2_500)]);

    const result = await enricher.enrich({ event: event(), projectId });
    if (!("workflow" in result.payload)) throw new Error("expected workflow payload");

    expect(result.payload.workflow.api_key).toBe("minted-run-key");
    expect(clock.mints).toBe(3);
    expect(clock.waits).toEqual([1_000, 2_500]);
  });

  /** @scenario "A run waits out a run key whose grants have not landed yet" */
  it("starts no mint once 45 seconds have passed and fails with the last refusal", async () => {
    const { enricher, clock } = clockedEnricher(Array.from({ length: 100 }, () => pending()));

    await expect(enricher.enrich({ event: event(), projectId })).rejects.toMatchObject({
      code: "authz_grant_not_confirmed",
      retryable: true,
    });
    expect(clock.nowMs).toBe(45_000);
    // Attempts at 0 s, 1 s, ... 44 s; none at 45 s.
    expect(clock.mints).toBe(45);
  });

  /** @scenario "A run waits out a run key whose grants have not landed yet" */
  it("answers a studio send at once, since the studio resends it itself", async () => {
    const { enricher, clock } = clockedEnricher([pending(), pending()]);

    await expect(
      enricher.enrich({ event: event(), projectId, waitForPendingGrant: false }),
    ).rejects.toMatchObject({ code: "authz_grant_not_confirmed", retryable: true });
    expect(clock.mints).toBe(1);
    expect(clock.waits).toEqual([]);
  });

  /** @scenario "A run waits out a run key whose grants have not landed yet" */
  it("fails at once on any other mint failure", async () => {
    const { enricher, clock } = clockedEnricher([
      new AuthzGrantNotConfirmedError({ retryable: false }),
    ]);

    await expect(enricher.enrich({ event: event(), projectId })).rejects.toMatchObject({
      code: "authz_grant_not_confirmed",
      retryable: false,
    });
    expect(clock.mints).toBe(1);
    expect(clock.waits).toEqual([]);
  });
});
