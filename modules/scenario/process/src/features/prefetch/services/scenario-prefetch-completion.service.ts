import { ApiKeyPermissionDeniedError } from "@langwatch/api-key-contract";
import { HandledError } from "@langwatch/handled-error";
import type { PrivateEndpointsHeaders } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { resolveRunTraceWait } from "@langwatch/scenario-contract";
import type {
  ResolvedRunTraceWait,
  ScenarioExecutionPrefetchInput,
  ScenarioExecutionPrefetchResult,
  TargetAdapterData,
  TargetConfig,
} from "@langwatch/scenario-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { resolveExecuteSyncRoute } from "../../../rules/execute-sync-route.rules.ts";
import type { ScenarioExecutionLookupService } from "../../../services/scenario-execution-lookup.service.ts";
import { type ScenarioModelParametersService } from "../../../services/scenario-model-parameters.service.ts";
import type { ScenarioRunKeyService } from "../../../services/scenario-run-key.service.ts";
import type { JudgePreviewModelParametersService } from "../../judge-preview/services/judge-preview-model-parameters.service.ts";
import type { ScenarioExecutionPrefetchConfig } from "./scenario-execution-prefetcher.service.ts";
import {
  ScenarioPrefetchModelResolutionService,
  type ResolvedModels,
} from "./scenario-prefetch-model-resolution.service.ts";
import {
  ScenarioPrefetchModelsService,
  type PreparedModels,
} from "./scenario-prefetch-models.service.ts";
import type { ScenarioTargetPrefetchService } from "./scenario-target-prefetch.service.ts";

const logger = createLogger("langwatch:scenarios:data-prefetcher");

export type ScenarioPrefetchLookups = {
  scenario: ReturnType<ScenarioExecutionLookupService["getScenarioExecution"]>;
  project: ReturnType<ScenarioExecutionLookupService["fetchProject"]>;
  adapter: ReturnType<ScenarioTargetPrefetchService["getTargetAdapter"]>;
};

type ScenarioResult = Awaited<ReturnType<ScenarioExecutionLookupService["getScenarioExecution"]>>;
type ProjectResult = Awaited<ReturnType<ScenarioExecutionLookupService["fetchProject"]>>;
type AdapterResult = Awaited<ReturnType<ScenarioTargetPrefetchService["getTargetAdapter"]>>;

type SettledLookup<T> = { found: true; value: T } | { found: false };

function extractSettled<T>(settled: PromiseSettledResult<T>): T {
  if (settled.status === "fulfilled") {
    return settled.value;
  }

  throw settled.reason;
}

function extractSettledOrMiss<T>(
  settled: PromiseSettledResult<T>,
  missCode: string,
): SettledLookup<T> {
  if (settled.status === "fulfilled") {
    return { found: true, value: settled.value };
  }
  if (HandledError.isHandled(settled.reason) && settled.reason.code === missCode) {
    return { found: false };
  }

  throw settled.reason;
}

type ValidatedLookups =
  | {
      success: true;
      scenario: ScenarioResult;
      project: { id: string };
      adapter: TargetAdapterData;
    }
  | { success: false; result: ScenarioExecutionPrefetchResult };

type CompletionOptions = {
  config: ScenarioExecutionPrefetchConfig;
  lookups: ScenarioExecutionLookupService;
  modelParameters: ScenarioModelParametersService;
  /** The judge's parameters when its model is LangWatch Judge (preview). */
  judgePreview: JudgePreviewModelParametersService;
  traces: TraceApi;
  /** Mints the per-run key a code agent's sandbox holds. */
  runKeys: Pick<ScenarioRunKeyService, "sandboxTokenFor">;
  /** Whether a code or workflow turn relays to the project's own engine. */
  workflows: Pick<WorkflowApi, "hasPerProjectEngines">;
};

export class ScenarioPrefetchCompletionService {
  static create(options: CompletionOptions): ScenarioPrefetchCompletionService {
    return new ScenarioPrefetchCompletionService(options);
  }

  private readonly modelPreparation: ScenarioPrefetchModelsService;
  private readonly modelResolution: ScenarioPrefetchModelResolutionService;

  private constructor(private readonly options: CompletionOptions) {
    this.modelPreparation = ScenarioPrefetchModelsService.create(options);
    this.modelResolution = ScenarioPrefetchModelResolutionService.create(options);
  }

  async complete(input: {
    context: ScenarioExecutionPrefetchInput["context"];
    target: TargetConfig;
    plan?: ScenarioExecutionPrefetchInput["plan"];
    lookups: ScenarioPrefetchLookups;
    /** The run's key, minted once by the prefetcher and shared with the child's environment. */
    runKey: Promise<string | undefined>;
    /** Whose run this is, and the key they started it with; the sandbox key acts as them too. */
    startedByUserId?: string | undefined;
    startedByApiKeyId?: string | undefined;
  }): Promise<ScenarioExecutionPrefetchResult> {
    const [scenario, project, adapter] = await Promise.allSettled([
      input.lookups.scenario,
      input.lookups.project,
      input.lookups.adapter,
    ]);
    const validated = this.validateLookups(input.context, input.target, {
      scenario,
      project,
      adapter,
    });
    if (!validated.success) {
      return validated.result;
    }

    const minted = await this.awaitRunKey({ runKey: input.runKey });
    if (!minted.success) return minted.result;
    const { runKey } = minted;

    this.applyPromptMappings(validated.adapter, input.target);
    await this.applySandboxKey({
      adapter: validated.adapter,
      projectId: input.context.projectId,
      startedByUserId: input.startedByUserId,
      startedByApiKeyId: input.startedByApiKeyId,
    });
    const models = await this.modelResolution.resolve({
      projectId: input.context.projectId,
      adapter: validated.adapter,
      scenario: validated.scenario,
      plan: input.plan,
    });
    if (!models.success) {
      return models.result;
    }

    const prepared = await this.modelPreparation.prepare({
      projectId: input.context.projectId,
      models,
      runKey,
    });
    const modelFailure = this.modelFailure(input.context, models, prepared);
    if (modelFailure) {
      return modelFailure;
    }

    const traceWait = await this.resolveTraceWait({
      context: input.context,
      target: input.target,
      scenario: validated.scenario,
      plan: input.plan,
    });

    logger.debug(
      {
        projectId: input.context.projectId,
        scenarioId: input.context.scenarioId,
        targetType: input.target.type,
      },
      "Prefetch complete",
    );

    return this.successResult({
      context: input.context,
      target: input.target,
      validated,
      models,
      prepared,
      traceWait,
      runKey,
      privateEndpointsHeaders: await this.options.modelParameters.privateEndpointsHeadersFor(
        input.context.projectId,
      ),
    });
  }

  /** A starter who lacks what the target needs is refused before the run, not partway in. */
  private async awaitRunKey(input: {
    runKey: Promise<string | undefined>;
  }): Promise<
    { success: true; runKey: string } | { success: false; result: ScenarioExecutionPrefetchResult }
  > {
    let runKey: string | undefined;
    try {
      runKey = await input.runKey;
    } catch (error) {
      if (error instanceof ApiKeyPermissionDeniedError)
        return { success: false, result: { success: false, error: error.message } };
      throw error;
    }
    if (runKey === undefined) throw new Error("A scenario run key was not minted");
    return { success: true, runKey };
  }

  /** Only targets whose judge fetches remote traces wait; plan, then scenario, then project. */
  private async resolveTraceWait(input: {
    context: ScenarioExecutionPrefetchInput["context"];
    target: TargetConfig;
    scenario: Extract<ValidatedLookups, { success: true }>["scenario"];
    plan: ScenarioExecutionPrefetchInput["plan"];
  }): Promise<ResolvedRunTraceWait | undefined> {
    if (input.target.type !== "http" && input.target.type !== "connected") return void 0;
    const project = await this.options.traces.resolveTraceSettleSettings({
      projectId: input.context.projectId,
    });
    return resolveRunTraceWait({
      plan: {
        traceQuietPeriodMs: input.plan?.traceQuietPeriodMs,
        traceWaitTimeoutMs: input.plan?.traceWaitTimeoutMs,
      },
      scenario: {
        traceQuietPeriodMs: input.scenario.traceQuietPeriodMs,
        traceWaitTimeoutMs: input.scenario.traceWaitTimeoutMs,
      },
      project: {
        traceQuietPeriodMs: project.quietPeriodMs,
        traceWaitTimeoutMs: project.waitTimeoutMs,
      },
    });
  }

  private validateLookups(
    context: ScenarioExecutionPrefetchInput["context"],
    target: TargetConfig,
    lookups: {
      scenario: PromiseSettledResult<ScenarioResult>;
      project: PromiseSettledResult<ProjectResult>;
      adapter: PromiseSettledResult<AdapterResult>;
    },
  ): ValidatedLookups {
    const scenario = extractSettledOrMiss(lookups.scenario, "scenario_not_found");
    const project = extractSettled(lookups.project);
    const adapter = extractSettledOrMiss(lookups.adapter, "scenario_target_not_found");

    if (!scenario.found) {
      logger.warn(
        { projectId: context.projectId, scenarioId: context.scenarioId },
        "Scenario not found",
      );

      return {
        success: false,
        result: {
          success: false,
          error: `Scenario ${context.scenarioId} not found`,
        },
      };
    }

    if (!project.success) {
      logger.warn({ projectId: context.projectId, error: project.error }, "Project fetch failed");

      return {
        success: false,
        result: { success: false, error: project.error },
      };
    }

    if (!adapter.found) {
      logger.warn(
        {
          projectId: context.projectId,
          targetType: target.type,
          targetReferenceId: target.referenceId,
        },
        "Target adapter not found",
      );

      return {
        success: false,
        result: {
          success: false,
          error: `${this.targetLabel(target)} ${target.referenceId} not found`,
        },
      };
    }

    if ("success" in adapter.value) {
      logger.warn(
        {
          projectId: context.projectId,
          targetType: target.type,
          reason: adapter.value.reason,
        },
        `Workflow LLM hydration failed: ${adapter.value.message}`,
      );

      return {
        success: false,
        result: {
          success: false,
          error: adapter.value.message,
          reason: adapter.value.reason,
        },
      };
    }

    return {
      success: true,
      scenario: scenario.value,
      project: project.data,
      adapter: adapter.value,
    };
  }

  private targetLabel(target: TargetConfig): string {
    switch (target.type) {
      case "prompt":
        return "Prompt";
      case "code":
        return "Code agent";
      case "workflow":
        return "Workflow agent";
      case "connected":
        return "Connected agent";
      case "http":
        return "HTTP agent";
      case "voice":
        return "Voice agent";
      case "connector":
        return "Scenario Connector agent";
    }
  }

  /** A suite pins its prompt target's mappings on the run it queues; any other run has none. */
  private applyPromptMappings(adapter: TargetAdapterData, target: TargetConfig): void {
    if (adapter.type !== "prompt") {
      return;
    }

    adapter.scenarioMappings = target.type === "prompt" ? target.scenarioMappings : undefined;
  }

  /**
   * The run's own sandbox key, holding only the agent cache. A run that cannot get one, its
   * starter lacking the cache included, still runs (main's tryGetAgentSandboxApiKey).
   */
  private async applySandboxKey(input: {
    adapter: TargetAdapterData;
    projectId: string;
    startedByUserId: string | undefined;
    startedByApiKeyId: string | undefined;
  }): Promise<void> {
    if (input.adapter.type !== "code") return;
    try {
      input.adapter.sandboxApiKey = await this.options.runKeys.sandboxTokenFor(input);
    } catch (error) {
      logger.warn(
        { projectId: input.projectId, error },
        "could not get an agent sandbox key; the run continues without the agent cache",
      );
    }
  }

  private modelFailure(
    context: ScenarioExecutionPrefetchInput["context"],
    models: Extract<ResolvedModels, { success: true }>,
    prepared: PreparedModels,
  ): ScenarioExecutionPrefetchResult | null {
    const checks = [
      { role: "adapter", model: models.adapter, result: prepared.adapter },
      { role: "user-simulator", model: models.simulator, result: prepared.simulator },
      { role: "judge", model: models.judge, result: prepared.judge },
    ];
    for (const check of checks) {
      if (!check.result || check.result.success) {
        continue;
      }

      logger.warn(
        {
          projectId: context.projectId,
          role: check.role,
          model: check.model,
          reason: check.result.reason,
        },
        `Failed to prepare model params: ${check.result.message}`,
      );

      return {
        success: false,
        error: check.result.message,
        reason: check.result.reason,
      };
    }

    return null;
  }

  private successResult(input: {
    context: ScenarioExecutionPrefetchInput["context"];
    target: TargetConfig;
    validated: Extract<ValidatedLookups, { success: true }>;
    models: Extract<ResolvedModels, { success: true }>;
    prepared: PreparedModels;
    traceWait: ResolvedRunTraceWait | undefined;
    runKey: string;
    privateEndpointsHeaders: PrivateEndpointsHeaders;
  }): ScenarioExecutionPrefetchResult {
    const { context, target, validated, models, prepared, traceWait, runKey } = input;
    const modelParams = prepared.adapter?.success ? prepared.adapter.params : void 0;
    if (!prepared.simulator.success || !prepared.judge.success) {
      throw new Error("Prepared model results were not validated");
    }

    return {
      success: true,
      data: {
        context,
        scenario: validated.scenario.config,
        parameters: validated.scenario.parameters,
        adapterData: validated.adapter,
        modelParams,
        simulatorModelParams: prepared.simulator.params,
        judgeModelParams: prepared.judge.params,
        nlpServiceUrl: this.options.config.nlpServiceUrl,
        executeSyncRoute: resolveExecuteSyncRoute({
          perProjectEngines: this.options.workflows.hasPerProjectEngines(),
          langwatchEndpoint: this.options.config.langwatchEndpoint,
          baseHost: this.options.config.publicBaseUrl ?? "",
          nlpServiceUrl: this.options.config.nlpServiceUrl,
        }),
        target,
        ...(target.type === "voice" ? { callerVoice: validated.scenario.callerVoice } : {}),
        ...traceWait,
        ...(Object.keys(input.privateEndpointsHeaders).length > 0
          ? { privateEndpointsHeaders: { ...input.privateEndpointsHeaders } }
          : {}),
      },
      telemetry: {
        endpoint: this.options.config.langwatchEndpoint,
        apiKey: runKey,
      },
      // The names, not the params: the caller that queues the run records
      // which models it ran on, and reads them back off the run a month later.
      resolvedModels: { simulatorModel: models.simulator, judgeModel: models.judge },
    };
  }
}
