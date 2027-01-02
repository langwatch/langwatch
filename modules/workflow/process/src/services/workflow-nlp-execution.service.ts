import { ValidationError } from "@langwatch/handled-error";
import {
  customModelEntrySchema,
  filterUnsupportedSamplingParams,
  resolveSupportedParameters,
  type ModelProviderSummary,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { wholeTimerMs } from "@langwatch/time";
import {
  getEntryInputs,
  llmConfigSchema,
  migrateDSLVersion,
  workflowEngineAnswerSchema,
  type StudioClientEvent,
  type Signature,
  type StudioNode,
  type StudioWorkflow,
  type WorkflowRunAnswer,
  WorkflowExecutionFailedError,
  WorkflowResultTooLargeError,
} from "@langwatch/workflow-contract";
import { z } from "zod";

import type {
  WorkflowExecutionInput,
  WorkflowId,
  WorkflowNlpRuntime,
} from "../app/workflow.app.ts";
import type { StudioEventPreparer } from "./studio-event-preparer.service.ts";

const logger = createLogger("langwatch:workflows:execution");

/**
 * The app's KSUID resource for a synthesized trace id
 * (`KSUID_RESOURCES.WORKFLOW_TRACE`). The literal, not the app's constant
 * table: the prefix is part of the id format already on storage.
 */
const WORKFLOW_TRACE_KSUID_RESOURCE = "workflowtrace";

type WorkflowNlpExecutionServiceOptions = {
  ids: WorkflowId;
  modelProviders: ModelProviderApi;
  nlpRuntime: WorkflowNlpRuntime;
  studioEvents: StudioEventPreparer;
};

const workflowExecutionControlsSchema = z.looseObject({
  trace_id: z
    .string()
    .optional()
    .catch(void 0),
  do_not_trace: z
    .boolean()
    .optional()
    .catch(void 0),
});

const looseLlmConfigSchema = llmConfigSchema.passthrough();

/** The two fields of a Lambda FunctionError payload worth an operator's eyes. */
const engineFailureSchema = z.object({
  errorType: z
    .string()
    .optional()
    .catch(void 0),
  errorMessage: z
    .string()
    .optional()
    .catch(void 0),
});

const ENGINE_ERROR_TYPE_MAX = 200;

/** What a Lambda engine reports when the function's answer is over the synchronous response cap. */
const ENGINE_RESPONSE_TOO_LARGE = "Function.ResponseSizeTooLarge";
const ENGINE_ERROR_MESSAGE_MAX = 1000;

/**
 * Error types the Lambda runtime raises itself (exit, timeout, out of memory), whose message
 * is the runtime's own text. Any other type is the workflow's code raising, whose message can
 * quote customer input or a credential, so only its type is logged.
 */
const RUNTIME_ERROR_TYPE = /^(Runtime|Sandbox)\./;

/**
 * Dispatches a version that WorkflowService already resolved through injected
 * process members. The executor never owns persistence or nlpgo setup.
 */
export class WorkflowNlpExecutionService {
  static create(options: WorkflowNlpExecutionServiceOptions): WorkflowNlpExecutionService {
    return new WorkflowNlpExecutionService(options);
  }

  private constructor(private readonly options: WorkflowNlpExecutionServiceOptions) {}

  async execute(input: WorkflowExecutionInput): Promise<WorkflowRunAnswer> {
    const workflow = migrateDSLVersion(input.version.dsl);
    const providers = await this.options.modelProviders.getForProject({
      projectId: input.projectId,
    });
    const controls = workflowExecutionControlsSchema.parse(input.inputs);

    WorkflowNlpExecutionService.assertRequiredInputs(workflow, input.inputs);
    WorkflowNlpExecutionService.assertRequiredModelKeys(workflow, providers);

    const traceId = controls.trace_id ?? this.options.ids.next(WORKFLOW_TRACE_KSUID_RESOURCE);
    const origin = input.origin ?? "workflow";
    const event: StudioClientEvent = {
      type: "execute_flow",
      payload: {
        trace_id: traceId,
        workflow: WorkflowNlpExecutionService.workflowPayload(workflow),
        inputs: [input.inputs],
        manual_execution_mode: false,
        do_not_trace: input.doNotTrace ?? controls.do_not_trace ?? false,
        ...(input.runEvaluations === undefined ? {} : { run_evaluations: input.runEvaluations }),
        origin,
      },
    };

    try {
      WorkflowNlpExecutionService.stripUnsupportedParams(providers, event.payload.workflow);
    } catch (error) {
      logger.warn(
        { err: error, projectId: input.projectId, workflowId: input.workflowId },
        "stripUnsupportedParams failed; forwarding original payload",
      );
    }

    const response = await this.options.nlpRuntime.dispatch({
      projectId: input.projectId,
      body: await this.options.studioEvents.enrich({
        event,
        projectId: input.projectId,
        principal: input.principal,
        ...(input.waitForPendingGrant === undefined
          ? {}
          : { waitForPendingGrant: input.waitForPendingGrant }),
      }),
      origin,
      causalityDepth: input.causalityDepth,
      parentTrace: input.parentTrace,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: wholeTimerMs(input.timeoutMs) }),
      ...(input.waitForPendingGrant === false ? { isBackground: true } : {}),
      ...(input.onlineEvaluation ? { onlineEvaluation: input.onlineEvaluation } : {}),
    });
    if (!response.ok) {
      throw await WorkflowNlpExecutionService.failedCallErrorOf({ response, input });
    }

    return workflowEngineAnswerSchema.parse(await response.json());
  }

  /** The error of a call the engine did not answer with a run, logged with what it said. */
  private static async failedCallErrorOf({
    response,
    input,
  }: {
    response: { status: number; statusText: string; text(): Promise<string> };
    input: Pick<WorkflowExecutionInput, "projectId" | "workflowId">;
  }): Promise<WorkflowResultTooLargeError | WorkflowExecutionFailedError> {
    const failure = await WorkflowNlpExecutionService.engineFailureOf(response);
    // The function ran and its answer was bigger than a synchronous call carries: the
    // workflow's own output is the cause, the sender's to shrink, not an engine fault.
    const isOversizedAnswer = failure.errorType === ENGINE_RESPONSE_TOO_LARGE;
    logger[isOversizedAnswer ? "warn" : "error"](
      {
        status: response.status,
        statusText: response.statusText,
        ...failure,
        projectId: input.projectId,
        workflowId: input.workflowId,
      },
      "nlpgo execute_sync returned a non-OK response",
    );
    if (isOversizedAnswer) return new WorkflowResultTooLargeError();
    return new WorkflowExecutionFailedError({
      meta: {
        upstreamStatus: response.status,
        ...(failure.errorType === undefined ? {} : { errorType: failure.errorType }),
      },
    });
  }

  /**
   * What the engine's runtime said when it raised: a Lambda FunctionError's payload names the
   * error's type and message, and without them a 502 "Unhandled" says nothing about the cause.
   * Only those two fields are read, capped; the message only for a runtime error type.
   */
  static async engineFailureOf(response: {
    text(): Promise<string>;
  }): Promise<{ errorType?: string; errorMessage?: string }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await response.text());
    } catch {
      return {};
    }
    const failure = engineFailureSchema.safeParse(parsed);
    if (!failure.success) return {};
    const { errorType, errorMessage } = failure.data;
    return {
      ...(errorType === undefined ? {} : { errorType: errorType.slice(0, ENGINE_ERROR_TYPE_MAX) }),
      ...(errorMessage === undefined || !RUNTIME_ERROR_TYPE.test(errorType ?? "")
        ? {}
        : { errorMessage: errorMessage.slice(0, ENGINE_ERROR_MESSAGE_MAX) }),
    };
  }

  /** The workflow as the engine wants it: named fields, nothing incidental. */
  private static workflowPayload(state: StudioWorkflow) {
    return {
      workflow_id: state.workflow_id,
      spec_version: state.spec_version,
      name: state.name,
      icon: state.icon,
      description: state.description,
      version: state.version,
      enable_tracing: state.enable_tracing,
      nodes: state.nodes,
      edges: state.edges,
      state: state.state,
      template_adapter: state.template_adapter,
      workflow_type: state.workflow_type,
    };
  }

  private static isSignatureNode(
    node: StudioWorkflow["nodes"][number],
  ): node is StudioNode<Signature> {
    return node.type === "signature";
  }

  private static customModelsForProvider(
    providers: Record<string, ModelProviderSummary>,
    provider: string,
  ) {
    return (providers[provider]?.customModels ?? []).map((model) =>
      customModelEntrySchema.parse({
        modelId: model.id,
        displayName: model.label,
        mode: model.type === "embedding" ? "embedding" : "chat",
        ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
        ...(model.supportedParameters === undefined
          ? {}
          : { supportedParameters: model.supportedParameters }),
        ...(model.multimodalInputs === undefined
          ? {}
          : { multimodalInputs: model.multimodalInputs }),
      }),
    );
  }

  private static filterLlmConfig(providers: Record<string, ModelProviderSummary>, value: unknown) {
    const parsed = looseLlmConfigSchema.safeParse(value);
    if (!parsed.success) {
      return null;
    }

    const provider = parsed.data.model.split("/")[0];
    const customModels = provider
      ? WorkflowNlpExecutionService.customModelsForProvider(providers, provider)
      : null;

    return filterUnsupportedSamplingParams(
      parsed.data,
      resolveSupportedParameters(parsed.data.model, { customModels }),
    );
  }

  /**
   * Strips every sampling parameter a node’s model does not list as supported. Public because
   * there are TWO dispatch chokepoints, not one: the sync execute above and the streaming
   * studio run.
   */
  static stripUnsupportedParams(
    providers: Record<string, ModelProviderSummary>,
    workflow: StudioWorkflow,
  ): void {
    for (const node of workflow.nodes) {
      if (!WorkflowNlpExecutionService.isSignatureNode(node)) {
        continue;
      }

      const rootLlm = WorkflowNlpExecutionService.filterLlmConfig(providers, node.data.llm);
      if (rootLlm) {
        node.data = { ...node.data, llm: rootLlm };
      }

      for (const parameter of node.data.parameters ?? []) {
        if (parameter.identifier !== "llm") {
          continue;
        }

        const value = WorkflowNlpExecutionService.filterLlmConfig(providers, parameter.value);
        if (value) {
          parameter.value = value;
        }
      }
    }
  }

  private static assertRequiredInputs(
    workflow: StudioWorkflow,
    inputs: Record<string, unknown>,
  ): void {
    const inputNames = new Set(Object.keys(inputs));
    const entryInputs = getEntryInputs(workflow.edges, workflow.nodes);

    for (const entry of entryInputs) {
      if (entry.optional) {
        continue;
      }

      const name = entry.sourceHandle?.split(".")[1];
      if (!name || inputNames.has(name)) {
        continue;
      }

      throw new ValidationError(`Missing required input: ${name}`, {
        meta: { input: name },
      });
    }
  }

  private static assertRequiredModelKeys(
    workflow: StudioWorkflow,
    providers: Record<string, { provider: string; customKeys: Record<string, unknown> | null }>,
  ): void {
    const modelsNeeded = workflow.nodes.flatMap((node) => {
      if (!WorkflowNlpExecutionService.isSignatureNode(node)) {
        return [];
      }

      const values = [
        node.data.llm,
        ...(node.data.parameters ?? [])
          .filter((parameter) => parameter.identifier === "llm")
          .map((parameter) => parameter.value),
      ];

      return values.flatMap((value) => {
        const parsed = looseLlmConfigSchema.safeParse(value);
        if (!parsed.success) {
          return [];
        }

        const provider = parsed.data.model.split("/")[0];

        return provider ? [provider] : [];
      });
    });
    const missingProvider = Object.values(providers).find(
      (provider) => !provider.customKeys && modelsNeeded.includes(provider.provider),
    );
    if (!missingProvider) {
      return;
    }

    throw new ValidationError(
      `Missing required LLM key: ${missingProvider.provider}. Please set the LLM key in the project settings`,
      { meta: { missingKey: missingProvider.provider } },
    );
  }
}
