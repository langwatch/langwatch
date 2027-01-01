import {
  modelProviderSummarySchema,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  llmConfigSchema,
  studioClientEventSchema,
  type StudioClientEvent,
} from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  type WorkflowId,
  type WorkflowNlpRuntime,
  type WorkflowNlpDispatchInput,
  type WorkflowNlpDispatchResponse,
} from "../../app/workflow.app.ts";
import { WorkflowNlpExecutionService } from "../workflow-nlp-execution.service.ts";
import { TestModelProviderService } from "./model-provider.service.fake.ts";

class FixedWorkflowId implements WorkflowId {
  next(): string {
    return "generated";
  }
}

class TestWorkflowNlpRuntime implements WorkflowNlpRuntime {
  constructor(
    private readonly dispatchNlp: (
      input: WorkflowNlpDispatchInput,
    ) => Promise<WorkflowNlpDispatchResponse>,
  ) {}

  dispatch(input: WorkflowNlpDispatchInput): Promise<WorkflowNlpDispatchResponse> {
    return this.dispatchNlp(input);
  }
}

const input = {
  projectId: "project_1",
  workflowId: "workflow_1",
  inputs: { ticket: "42", trace_id: "trace_generated" },
  version: {
    id: "version_1",
    workflowId: "workflow_1",
    projectId: "project_1",
    version: "1",
    autoSaved: false,
    commitMessage: "first",
    authorId: null,
    parentId: null,
    dsl: {
      spec_version: "1.5",
      workflow_id: "workflow_1",
      name: "Triage",
      icon: "",
      description: "",
      version: "1",
      nodes: [],
      edges: [],
      state: {},
      template_adapter: "default",
      enable_tracing: true,
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  },
};

describe("WorkflowNlpExecutionService", () => {
  it("passes the caller's signal to the engine call, which an abort stops", async () => {
    const caller = new AbortController();
    const dispatchNlp = vi.fn(
      (dispatched: WorkflowNlpDispatchInput) =>
        new Promise<WorkflowNlpDispatchResponse>((_resolve, reject) => {
          dispatched.signal?.addEventListener("abort", () => reject(dispatched.signal?.reason));
        }),
    );
    const studioEvents = {
      enrich: async (event: { event: StudioClientEvent }) => event.event,
      prepare: async (event: { event: StudioClientEvent }) => event.event,
    };
    const execution = WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: createApiFixture<ModelProviderApi>({ getForProject: async () => ({}) }),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
      studioEvents,
    }).execute({ ...input, signal: caller.signal });
    await vi.waitFor(() => expect(dispatchNlp).toHaveBeenCalled());
    caller.abort();

    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    expect(dispatchNlp.mock.calls[0]?.[0].signal).toBe(caller.signal);
  });

  /** @scenario "A queued online evaluation says that nobody waits for it" */
  it.each([
    [{ waitForPendingGrant: false }, true],
    [{}, undefined],
  ])("dispatches a run started with %j as background: %s", async (options, isBackground) => {
    const dispatchNlp = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ result: {}, status: "success" }),
    });

    await WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService(),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
      studioEvents: {
        enrich: async ({ event }: { event: StudioClientEvent }) => event,
        prepare: async ({ event }: { event: StudioClientEvent }) => event,
      },
    }).execute({ ...input, ...options });

    expect(dispatchNlp.mock.calls[0]?.[0].isBackground).toBe(isBackground);
  });

  it("tells the run key's mint not to wait when the caller retries a pending key itself", async () => {
    const enriched: { waitForPendingGrant?: boolean }[] = [];
    const studioEvents = {
      enrich: async (event: { event: StudioClientEvent; waitForPendingGrant?: boolean }) => {
        enriched.push(event);
        return event.event;
      },
      prepare: async (event: { event: StudioClientEvent }) => event.event,
    };

    await WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService(),
      nlpRuntime: new TestWorkflowNlpRuntime(
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({ result: {}, status: "success" }),
        }),
      ),
      studioEvents,
    }).execute({ ...input, waitForPendingGrant: false });

    expect(enriched[0]).toMatchObject({ waitForPendingGrant: false });
  });

  it("dispatches the already-resolved version without a persistence dependency", async () => {
    const dispatchNlp = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ result: {}, status: "success" }),
    });
    const runtime = {
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService(),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
    };
    const studioEvents = {
      enrich: async (event: { event: StudioClientEvent }) => event.event,
      prepare: async (event: { event: StudioClientEvent }) => event.event,
    };

    const result = await WorkflowNlpExecutionService.create({
      ...runtime,
      studioEvents,
    }).execute({ ...input, timeoutMs: 12_000.7 });

    expect(result).toEqual({ result: {}, status: "success" });
    expect(dispatchNlp).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project_1",
        origin: "workflow",
        timeoutMs: 12_000,
        body: expect.objectContaining({
          payload: expect.objectContaining({ trace_id: "trace_generated" }),
        }),
      }),
    );
  });

  it("removes unsupported parameters from root and parameter LLM slots", async () => {
    const dispatchNlp = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ result: {}, status: "success" }),
    });
    const provider = modelProviderSummarySchema.parse({
      id: "provider_1",
      organizationId: "organization_1",
      provider: "openai",
      name: "OpenAI",
      enabled: true,
      routingHandle: null,
      scopes: [],
      customKeys: {},
      customModels: [
        {
          id: "custom-model",
          label: "Custom model",
          type: "chat",
          supportedParameters: ["temperature"],
        },
      ],
      customEmbeddingsModels: [],
      extraHeaders: [],
      rateLimitRpm: null,
      rateLimitTpm: null,
      rateLimitRpd: null,
      fallbackPriorityGlobal: null,
      providerConfig: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      isSystem: false,
      embeddingsUnsupported: false,
    });
    const executor = WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService({ openai: provider }),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
      studioEvents: {
        enrich: async (event) => event.event,
        prepare: async (event) => event.event,
      },
    });

    await executor.execute({
      ...input,
      version: {
        ...input.version,
        dsl: {
          ...input.version.dsl,
          nodes: [
            {
              id: "signature",
              type: "signature",
              position: { x: 0, y: 0 },
              data: {
                llm: {
                  model: "openai/custom-model",
                  temperature: 0.4,
                  top_p: 0.8,
                },
                parameters: [
                  {
                    identifier: "llm",
                    type: "llm",
                    value: {
                      model: "openai/custom-model",
                      temperature: 0.5,
                      top_p: 0.9,
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    });

    const event = studioClientEventSchema.parse(dispatchNlp.mock.calls[0]?.[0]?.body);
    if (event.type !== "execute_flow") {
      throw new Error("Expected an execute_flow event.");
    }

    const signature = event.payload.workflow.nodes[0];
    const signatureData = z.looseObject({ llm: llmConfigSchema.optional() }).parse(signature?.data);
    const parameter = signature?.data.parameters?.[0];

    expect(signatureData.llm).toEqual({
      model: "openai/custom-model",
      temperature: 0.4,
    });
    expect(parameter?.value).toEqual({
      model: "openai/custom-model",
      temperature: 0.5,
    });
  });

  /** @scenario "Execution dispatch is a Workflow server concern" */
  it("refuses a run missing a required entry input before anything reaches the engine", async () => {
    const dispatchNlp = vi.fn();
    const executor = WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService(),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
      studioEvents: {
        enrich: async (event) => event.event,
        prepare: async (event) => event.event,
      },
    });

    await expect(
      executor.execute({
        ...input,
        inputs: {},
        version: {
          ...input.version,
          dsl: {
            ...input.version.dsl,
            nodes: [
              {
                id: "entry",
                type: "entry",
                position: { x: 0, y: 0 },
                data: { name: "Entry", outputs: [{ identifier: "question", type: "str" }] },
              },
              {
                id: "end",
                type: "end",
                position: { x: 1, y: 0 },
                data: { name: "End", inputs: [{ identifier: "question", type: "str" }] },
              },
            ],
            edges: [
              {
                id: "edge",
                source: "entry",
                sourceHandle: "outputs.question",
                target: "end",
                targetHandle: "inputs.question",
              },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({ code: "validation_error", meta: { input: "question" } });
    expect(dispatchNlp).not.toHaveBeenCalled();
  });

  /** @scenario "Execution dispatch is a Workflow server concern" */
  it("refuses a run whose model's provider has no key before anything reaches the engine", async () => {
    const dispatchNlp = vi.fn();
    const provider = modelProviderSummarySchema.parse({
      id: "provider_1",
      organizationId: "organization_1",
      provider: "openai",
      name: "OpenAI",
      enabled: true,
      routingHandle: null,
      scopes: [],
      customKeys: null,
      customModels: [],
      customEmbeddingsModels: [],
      extraHeaders: [],
      rateLimitRpm: null,
      rateLimitTpm: null,
      rateLimitRpd: null,
      fallbackPriorityGlobal: null,
      providerConfig: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      isSystem: false,
      embeddingsUnsupported: false,
    });
    const executor = WorkflowNlpExecutionService.create({
      ids: new FixedWorkflowId(),
      modelProviders: new TestModelProviderService({ openai: provider }),
      nlpRuntime: new TestWorkflowNlpRuntime(dispatchNlp),
      studioEvents: {
        enrich: async (event) => event.event,
        prepare: async (event) => event.event,
      },
    });

    await expect(
      executor.execute({
        ...input,
        version: {
          ...input.version,
          dsl: {
            ...input.version.dsl,
            nodes: [
              {
                id: "signature",
                type: "signature",
                position: { x: 0, y: 0 },
                data: { llm: { model: "openai/gpt-5-mini" } },
              },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({ code: "validation_error", meta: { missingKey: "openai" } });
    expect(dispatchNlp).not.toHaveBeenCalled();
  });
});
