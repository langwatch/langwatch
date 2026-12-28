import { AgentNotFoundError, type AgentApi, type HttpAgentConfig } from "@langwatch/agent-contract";
import type { ApiKeyApi, MintRunKeyInput } from "@langwatch/api-key-contract";
import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { nowInstant } from "@langwatch/time";
import {
  LlmModelNotSetError,
  httpAgentIdsOf,
  llmConfigSchema,
  nodesWithStoredHttpAgentSecrets,
  normalizeWorkflowLlmConfig,
  parseStudioWorkflow,
  runKeyPermissions,
  type LLMConfig,
  type ServerWorkflow,
  type StudioClientEvent,
  type StudioWorkflow,
  type WorkflowRunPrincipal,
  WorkflowModelProviderUnavailableError,
} from "@langwatch/workflow-contract";

import type {
  WorkflowLlmParameterResolution,
  WorkflowLlmParameters,
  WorkflowProjectEnvironment,
} from "../app/workflow.app.ts";

const workflowLlmConfigSchema = llmConfigSchema.passthrough().nullish();

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type StudioWorkflowEventEnricherOptions = {
  projectEnvironment: WorkflowProjectEnvironment;
  llmParameters: WorkflowLlmParameters;
  /** The saved HTTP agents a graph's nodes run, read for the credentials the graph
   * does not carry. */
  agents: Pick<AgentApi, "getById">;
  /** The key every run calls LangWatch with: its starter's, or an ownerless one. */
  runKeys: Pick<ApiKeyApi, "mintRunKey">;
  /** The life a dispatch's key must still have when handed out: the engine's own bound. */
  dispatchKeyFloorMs: number;
  /** Waits between mints of a key whose grants have not landed; a timer unless a test drives it. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/** Longer than a shared mint's claim (30 s), so a claimant that died mid-deploy is outlived. */
const PENDING_GRANT_BUDGET_MS = 45_000;
const PENDING_GRANT_RETRY_MS = 1_000;

type WorkflowEvent = Exclude<StudioClientEvent, { type: "is_alive" | "stop_execution" }>;

export type StudioEventEnricher = {
  enrich(input: {
    event: StudioClientEvent;
    projectId: string;
    principal?: WorkflowRunPrincipal | undefined;
    waitForPendingGrant?: boolean;
  }): Promise<StudioClientEvent>;
};

/**
 * Adds runtime project credentials, secrets and LiteLLM parameters to a
 * validated Studio event. Process-specific reads stay behind named ports.
 */
export class StudioWorkflowEventEnricherService implements StudioEventEnricher {
  static create(options: StudioWorkflowEventEnricherOptions): StudioWorkflowEventEnricherService {
    return new StudioWorkflowEventEnricherService(options);
  }

  private constructor(private readonly options: StudioWorkflowEventEnricherOptions) {}

  async enrich(input: {
    event: StudioClientEvent;
    projectId: string;
    principal?: WorkflowRunPrincipal | undefined;
    waitForPendingGrant?: boolean;
  }): Promise<StudioClientEvent> {
    const event = input.event;
    if (event.type === "is_alive" || event.type === "stop_execution") {
      return event;
    }

    const { workflow, resolutions } = await this.enrichWorkflow({
      event,
      projectId: input.projectId,
      principal: input.principal,
      pendingGrantBudgetMs: input.waitForPendingGrant === false ? 0 : PENDING_GRANT_BUDGET_MS,
    });

    return this.withWorkflow(event, workflow, resolutions);
  }

  private async enrichWorkflow(input: {
    event: Exclude<StudioClientEvent, { type: "is_alive" | "stop_execution" }>;
    projectId: string;
    principal: WorkflowRunPrincipal | undefined;
    pendingGrantBudgetMs: number;
  }): Promise<{
    workflow: ServerWorkflow;
    resolutions: readonly WorkflowLlmParameterResolution[];
  }> {
    const event = input.event;
    const studioWorkflow = parseStudioWorkflow(event.payload.workflow);
    const workflowId = studioWorkflow.workflow_id;
    if (!workflowId) {
      throw new Error("Workflow ID is required");
    }

    const llmConfigs = this.llmConfigs(event, studioWorkflow.nodes);
    const withStored = await this.withStoredAgentSecrets({
      nodes: studioWorkflow.nodes,
      projectId: input.projectId,
    });
    const [environment, resolutions] = await Promise.all([
      this.options.projectEnvironment.get({
        projectId: input.projectId,
        workflow: { ...studioWorkflow, nodes: withStored },
      }),
      this.options.llmParameters.resolve({
        projectId: input.projectId,
        models: llmConfigs.map((config) => config.llm.model),
      }),
    ]);

    const apiKey = await this.mintRunKey({
      budgetMs: input.pendingGrantBudgetMs,
      key: {
        userId: input.principal?.userId ?? null,
        ...(input.principal?.callerApiKeyId
          ? { callerApiKeyId: input.principal.callerApiKeyId }
          : {}),
        projectId: input.projectId,
        permissions: [
          ...runKeyPermissions({
            eventType: event.type,
            nodeId: "node_id" in event.payload ? event.payload.node_id : undefined,
            nodes: studioWorkflow.nodes,
          }),
        ],
        minRemainingMs: this.options.dispatchKeyFloorMs,
      },
    });

    return {
      resolutions,
      workflow: {
        ...studioWorkflow,
        workflow_id: workflowId,
        api_key: apiKey,
        project_id: input.projectId,
        secrets: environment.secrets,
        nodes: await this.enrichNodes({ nodes: withStored, resolutions }),
      },
    };
  }

  /**
   * The run's key, minted again while its grants have not landed (a retryable
   * authz_grant_not_confirmed): a retry resumes the same pending key, never writes another.
   * No attempt starts once the budget is spent; the last refusal is the answer.
   */
  private async mintRunKey({
    key,
    budgetMs,
  }: {
    key: MintRunKeyInput;
    budgetMs: number;
  }): Promise<string> {
    const now = this.options.now ?? (() => nowInstant().epochMilliseconds);
    const sleep = this.options.sleep ?? defaultSleep;
    const deadline = now() + budgetMs;
    let attempt = await this.mintOrPending(key);
    while ("pending" in attempt && now() < deadline) {
      const { retryAfterMs } = attempt.pending;
      await sleep(Math.min(retryAfterMs ?? PENDING_GRANT_RETRY_MS, deadline - now()));
      if (now() >= deadline) break;
      attempt = await this.mintOrPending(key);
    }
    if ("pending" in attempt) throw attempt.pending;
    return attempt.token;
  }

  /** The minted token, or the retryable pending-grant refusal; any other failure throws. */
  private async mintOrPending(
    input: MintRunKeyInput,
  ): Promise<{ token: string } | { pending: AuthzGrantNotConfirmedError }> {
    try {
      return { token: await this.options.runKeys.mintRunKey(input) };
    } catch (error) {
      if (AuthzGrantNotConfirmedError.is(error) && error.retryable) return { pending: error };
      throw error;
    }
  }

  private async withStoredAgentSecrets(input: {
    nodes: StudioWorkflow["nodes"];
    projectId: string;
  }): Promise<StudioWorkflow["nodes"]> {
    const stored = new Map<string, HttpAgentConfig>();
    await Promise.all(
      httpAgentIdsOf(input.nodes).map(async (id) => {
        const agent = await this.storedAgent({ id, projectId: input.projectId });
        if (agent?.type === "http") stored.set(id, agent.config);
      }),
    );

    return nodesWithStoredHttpAgentSecrets({ nodes: input.nodes, stored });
  }

  private async storedAgent(input: { id: string; projectId: string }) {
    try {
      return await this.options.agents.getById(input);
    } catch (error) {
      if (error instanceof AgentNotFoundError) return null;
      throw error;
    }
  }

  private async enrichNodes({
    nodes,
    resolutions,
  }: {
    nodes: StudioWorkflow["nodes"];
    resolutions: readonly WorkflowLlmParameterResolution[];
  }): Promise<StudioWorkflow["nodes"]> {
    return Promise.all(
      nodes.map(async (node) => {
        const parameters = await Promise.all(
          node.data.parameters?.map(async (parameter) => {
            if (parameter.type !== "llm") {
              return parameter;
            }

            const llm = workflowLlmConfigSchema.parse(parameter.value);

            return {
              ...parameter,
              value: this.enrichLlm({
                llm,
                nodeName: node.data.name ?? node.id,
                resolutions,
              }),
            };
          }) ?? [],
        );

        return { ...node, data: { ...node.data, parameters } };
      }),
    );
  }

  private withWorkflow(
    event: WorkflowEvent,
    workflow: ServerWorkflow,
    resolutions: readonly WorkflowLlmParameterResolution[],
  ): StudioClientEvent {
    if (event.type === "execute_optimization" && event.payload.params.llm) {
      event.payload.params.llm = this.enrichLlm({
        llm: event.payload.params.llm,
        resolutions,
      });
    }

    return this.attachWorkflow(event, workflow);
  }

  private attachWorkflow<Event extends WorkflowEvent>(
    event: Event,
    workflow: ServerWorkflow,
  ): Event {
    return {
      ...event,
      payload: {
        ...event.payload,
        workflow,
      },
    };
  }

  private llmConfigs(
    event: WorkflowEvent,
    nodes: StudioWorkflow["nodes"],
  ): { llm: LLMConfig; nodeName?: string }[] {
    const parameters: { llm: LLMConfig; nodeName?: string }[] = nodes.flatMap((node) =>
      (node.data.parameters ?? []).flatMap((parameter) => {
        if (parameter.type !== "llm") {
          return [];
        }

        const llm = workflowLlmConfigSchema.parse(parameter.value);
        if (!llm?.model) {
          throw new LlmModelNotSetError(node.data.name ?? node.id);
        }

        return [{ llm, nodeName: node.data.name ?? node.id }];
      }),
    );

    if (event.type === "execute_optimization" && event.payload.params.llm) {
      if (!event.payload.params.llm.model) {
        throw new LlmModelNotSetError();
      }

      parameters.push({ llm: event.payload.params.llm });
    }

    return parameters;
  }

  private enrichLlm(input: {
    llm: LLMConfig | null | undefined;
    nodeName?: string;
    resolutions: readonly WorkflowLlmParameterResolution[];
  }): LLMConfig {
    const llm = input.llm;
    if (!llm?.model) {
      throw new LlmModelNotSetError(input.nodeName);
    }

    const provider = llm.model.split("/")[0]!;
    const resolution = input.resolutions.find((item) => item.model === llm.model);
    if (!resolution || !resolution.configured) {
      throw new WorkflowModelProviderUnavailableError({ provider, disabled: false });
    }

    if (!resolution.enabled) {
      throw new WorkflowModelProviderUnavailableError({ provider, disabled: true });
    }

    if (!resolution.litellmParams) {
      throw new Error(`LiteLLM parameters missing for model: ${llm.model}`);
    }

    return {
      ...normalizeWorkflowLlmConfig(llm),
      litellm_params: resolution.litellmParams,
    };
  }
}
