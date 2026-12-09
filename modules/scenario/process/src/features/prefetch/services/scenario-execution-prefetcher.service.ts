import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import {
  isAgentTestScenarioId,
  type RunSecretCiphertext,
  type ScenarioChildEnvironment,
  type ScenarioExecutionPrefetchInput,
  type ScenarioExecutionPrefetchResult,
  type ScenarioExecutionPreparation,
} from "@langwatch/scenario-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { ScenarioRunSecretSeal } from "../../../repositories/scenario.repository.ts";
import { redTeamRunEnvironment } from "../../../rules/red-team-job.rules.ts";
import { hookCallsEnvironment } from "../../../rules/scenario-run-hooks.rules.ts";
import { ScenarioExecutionLookupService } from "../../../services/scenario-execution-lookup.service.ts";
import { ScenarioModelParametersService } from "../../../services/scenario-model-parameters.service.ts";
import { ScenarioRunKeyService } from "../../../services/scenario-run-key.service.ts";
import { ScenarioRunSecretsService } from "../../../services/scenario-run-secrets.service.ts";
import { ScenarioWorkflowHydratorService } from "../../../services/scenario-workflow-hydrator.service.ts";
import type { ScenarioService } from "../../../services/scenario.service.ts";
import type { JudgePreviewAvailabilityService } from "../../judge-preview/services/judge-preview-availability.service.ts";
import { JudgePreviewModelParametersService } from "../../judge-preview/services/judge-preview-model-parameters.service.ts";
import { AgentTestPrefetchService } from "./agent-test-prefetch.service.ts";
import type { ConnectorTargetReader } from "./scenario-connector-target.service.ts";
import {
  ScenarioPrefetchCompletionService,
  type ScenarioPrefetchLookups,
} from "./scenario-prefetch-completion.service.ts";
import {
  ScenarioTargetPrefetchService,
  type VoiceTargetReader,
} from "./scenario-target-prefetch.service.ts";

const logger = createLogger("langwatch:scenarios:data-prefetcher");

/** Typed boot configuration needed to prepare one isolated scenario child. */
export interface ScenarioExecutionPrefetchConfig {
  langwatchEndpoint: string;
  nlpServiceUrl: string;
  legacyDefaultModel: string;
  /** The deployment's public origin: the relay address when no endpoint is configured. */
  publicBaseUrl?: string;
}

type ScenarioExecutionPrefetcherServiceOptions = {
  /** Opens a run's secret parameters: the scenario repository's own operation. */
  runSecretSeal: ScenarioRunSecretSeal;
  config: ScenarioExecutionPrefetchConfig;
  scenarios: ScenarioService;
  prompts: PromptApi;
  agents: AgentApi;
  workflows: WorkflowApi;
  projects: ProjectApi;
  modelProviders: ModelProviderApi;
  secrets: SecretApi;
  traces: TraceApi;
  /** Mints the run's keys: the child's, and a code agent's sandbox key. */
  apiKeys: Pick<ApiKeyApi, "mintRunKey" | "mintAgentSandboxKey">;
  voiceTargets: VoiceTargetReader | null;
  connectorTargets: ConnectorTargetReader | null;
  /** Whether LangWatch Judge (preview) may judge a project's run. */
  judgePreviewAvailability: JudgePreviewAvailabilityService;
};

type DecryptedRunSecrets =
  | { success: true; values: Record<string, string> }
  | { success: false; error: string };

export class ScenarioExecutionPrefetcherService {
  static create(
    options: ScenarioExecutionPrefetcherServiceOptions,
  ): ScenarioExecutionPrefetcherService {
    const modelParameters = ScenarioModelParametersService.create(options.modelProviders);
    const lookups = ScenarioExecutionLookupService.create({
      scenarios: options.scenarios,
      projects: options.projects,
      modelProviders: options.modelProviders,
    });
    const workflowHydrator = ScenarioWorkflowHydratorService.create(modelParameters);
    const targets = ScenarioTargetPrefetchService.create({
      prompts: options.prompts,
      agents: options.agents,
      workflows: options.workflows,
      secrets: options.secrets,
      workflowHydrator,
      legacyDefaultModel: options.config.legacyDefaultModel,
      langwatchEndpoint: options.config.langwatchEndpoint,
      voiceTargets: options.voiceTargets,
      connectorTargets: options.connectorTargets,
    });
    const runKeys = ScenarioRunKeyService.create({ apiKeys: options.apiKeys });
    const completion = ScenarioPrefetchCompletionService.create({
      config: options.config,
      lookups,
      modelParameters,
      judgePreview: JudgePreviewModelParametersService.create({
        availability: options.judgePreviewAvailability,
        langwatchEndpoint: options.config.langwatchEndpoint,
      }),
      traces: options.traces,
      runKeys,
      workflows: options.workflows,
    });
    const runSecrets = ScenarioRunSecretsService.create(options.runSecretSeal);

    return new ScenarioExecutionPrefetcherService({
      options,
      runKeys,
      runSecrets,
      lookups,
      targets,
      completion,
    });
  }

  private readonly options: ScenarioExecutionPrefetcherServiceOptions;
  private readonly runKeys: ScenarioRunKeyService;
  private readonly runSecrets: ScenarioRunSecretsService;
  private readonly lookups: ScenarioExecutionLookupService;
  private readonly targets: ScenarioTargetPrefetchService;
  private readonly completion: ScenarioPrefetchCompletionService;

  private constructor(collaborators: {
    options: ScenarioExecutionPrefetcherServiceOptions;
    runKeys: ScenarioRunKeyService;
    runSecrets: ScenarioRunSecretsService;
    lookups: ScenarioExecutionLookupService;
    targets: ScenarioTargetPrefetchService;
    completion: ScenarioPrefetchCompletionService;
  }) {
    this.options = collaborators.options;
    this.runKeys = collaborators.runKeys;
    this.runSecrets = collaborators.runSecrets;
    this.lookups = collaborators.lookups;
    this.targets = collaborators.targets;
    this.completion = collaborators.completion;
  }

  // Arrow instance properties, not prototype methods: tests hold a bare
  // Object.create(prototype) instance and monkey-patch these directly to
  // assert on them, which is unsafe against a method-shorthand member.
  prefetch = (input: ScenarioExecutionPrefetchInput): Promise<ScenarioExecutionPrefetchResult> => {
    return this.prepare(input).result;
  };

  prepare = (input: ScenarioExecutionPrefetchInput): ScenarioExecutionPreparation => {
    const { context, target } = input;
    logger.debug(
      {
        projectId: context.projectId,
        scenarioId: context.scenarioId,
        batchRunId: context.batchRunId,
        targetType: target.type,
      },
      "Prefetching scenario data",
    );

    // An agent test has no scenario row: it reads the project and the agent, as on main.
    if (isAgentTestScenarioId(context.scenarioId)) return this.prepareAgentTest(input);

    const runSecrets = this.decryptRunSecrets(context.secretParameters);
    if (!runSecrets.success) {
      return this.failedPreparation(runSecrets.error);
    }

    const lookups = this.startLookups(input, runSecrets.values);

    const runKey = lookups.adapter.then((adapter) =>
      "success" in adapter
        ? undefined
        : this.runKeys.tokenFor({
            projectId: context.projectId,
            adapter,
            startedByUserId: input.startedByUserId,
            startedByApiKeyId: input.startedByApiKeyId,
            ...scenarioRunRequestOf(input),
          }),
    );

    return {
      childEnvironment: Promise.all([lookups.scenario, lookups.project, runKey, lookups.adapter])
        .then(([scenario, project, apiKey, adapter]) => {
          if (!project.success || apiKey === undefined) {
            return null;
          }
          // A voice child needs the caller's keys, which arrive with the prefetched data.
          if (target.type === "voice") {
            return null;
          }

          return {
            labels: scenario.config.labels,
            telemetry: {
              endpoint: this.options.config.langwatchEndpoint,
              apiKey,
            },
            ...("success" in adapter ? {} : hookCallsEnvironment(adapter)),
            ...redTeamRunEnvironment(scenario.config),
          };
        })
        .catch(() => null),
      result: this.completion.complete({
        context,
        target,
        plan: input.plan,
        lookups,
        runKey,
        startedByUserId: input.startedByUserId,
        startedByApiKeyId: input.startedByApiKeyId,
      }),
    };
  };

  private prepareAgentTest({
    context,
    target,
    startedByUserId,
    startedByApiKeyId,
  }: ScenarioExecutionPrefetchInput): ScenarioExecutionPreparation {
    const { projectId } = context;
    let announce: (environment: ScenarioChildEnvironment | null) => void = () => void 0;
    const childEnvironment = new Promise<ScenarioChildEnvironment | null>((resolve) => {
      announce = resolve;
    });

    const result = AgentTestPrefetchService.create({ workflows: this.options.workflows }).prefetch({
      context,
      target,
      config: this.options.config,
      reads: {
        project: async () => {
          const project = await this.lookups.fetchProject(projectId);
          return project.success ? { success: true, data: { organizationId: null } } : project;
        },
        adapter: () =>
          this.targets
            .getTargetAdapter({ projectId, target, runSecretValues: {} })
            .catch((error: unknown) => {
              if (HandledError.isHandled(error) && error.code === "scenario_target_not_found") {
                return null;
              }
              throw error;
            }),
        agentName: async () =>
          (await this.options.agents.getNamesByIds({ ids: [target.referenceId], projectId }))[0]
            ?.name ?? null,
        runKey: (adapter) =>
          this.runKeys.tokenFor({
            projectId,
            adapter,
            startedByUserId,
            startedByApiKeyId,
            ...scenarioRunRequestOf({ context, target }),
          }),
      },
      onChildEnvReady: announce,
    });
    // A run that fails before announcing starts no child.
    void result.then(
      () => announce(null),
      () => announce(null),
    );

    return { childEnvironment, result };
  }

  private decryptRunSecrets(ciphertext: RunSecretCiphertext | undefined): DecryptedRunSecrets {
    if (!ciphertext || Object.keys(ciphertext).length === 0) {
      return { success: true, values: {} };
    }

    try {
      return { success: true, values: this.runSecrets.decrypt(ciphertext) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private failedPreparation(error: string): ScenarioExecutionPreparation {
    return {
      childEnvironment: Promise.resolve(null),
      result: Promise.resolve({ success: false, error }),
    };
  }

  private startLookups(
    input: ScenarioExecutionPrefetchInput,
    runSecretValues: Record<string, string>,
  ): ScenarioPrefetchLookups {
    const { context, target } = input;

    return {
      scenario: this.lookups.getScenarioExecution({
        projectId: context.projectId,
        scenarioId: context.scenarioId,
        suppliedParameters: context.parameters,
      }),
      project: this.lookups.fetchProject(context.projectId),
      adapter: this.targets.getTargetAdapter({
        projectId: context.projectId,
        target,
        runSecretValues,
      }),
    };
  }
}

/** The run a prepared run's key is minted for; a validation prefetch names none (ADR-228). */
function scenarioRunRequestOf({
  context,
  target,
}: Pick<ScenarioExecutionPrefetchInput, "context" | "target">):
  | { scenarioRun: { runId: string; targetType: string } }
  | Record<string, never> {
  return context.scenarioRunId
    ? { scenarioRun: { runId: context.scenarioRunId, targetType: target.type } }
    : {};
}
