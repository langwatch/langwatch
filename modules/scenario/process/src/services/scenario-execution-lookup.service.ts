import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  declaredScenarioParameters,
  mergeRunParameters,
  partitionParameterDefinitions,
  renderScenarioContent,
  type RunParameterValues,
  withoutParameterNames,
  type ScenarioConfig,
  parseCallerVoiceConfig,
  type CallerVoiceConfig,
} from "@langwatch/scenario-contract";

import { scenarioRunKindFields } from "../rules/red-team-job.rules.ts";
import type { ScenarioService } from "./scenario.service.ts";

type FetchProjectResult =
  | { success: true; data: { id: string } }
  | { success: false; error: string };

export class ScenarioExecutionLookupService {
  static create(options: {
    scenarios: ScenarioService;
    projects: ProjectApi;
    modelProviders: ModelProviderApi;
  }): ScenarioExecutionLookupService {
    return new ScenarioExecutionLookupService(options);
  }

  private constructor(
    private readonly options: {
      scenarios: ScenarioService;
      projects: ProjectApi;
      modelProviders: ModelProviderApi;
    },
  ) {}

  async getScenarioExecution({
    projectId,
    scenarioId,
    suppliedParameters,
  }: {
    projectId: string;
    scenarioId: string;
    suppliedParameters?: RunParameterValues;
  }): Promise<{
    config: ScenarioConfig;
    parameters: RunParameterValues;
    simulatorModel: string | null;
    judgeModel: string | null;
    traceQuietPeriodMs: number | null;
    traceWaitTimeoutMs: number | null;
    callerVoice: CallerVoiceConfig;
  }> {
    const scenario = await this.options.scenarios.getById({
      projectId,
      id: scenarioId,
    });

    const { definitions, situation } = declaredScenarioParameters({
      parameters: scenario.parameters,
      situation: scenario.situation,
    });
    // The secret declarations are taken out before the merge, so no secret value
    // can reach `params` or the scenario's own text. They stay in
    // `declaredNames`, which is what makes a `params.SECRET` reference fail here
    // as a backstop, the same way the run request already refused it.
    const { plain, secret } = partitionParameterDefinitions(definitions);
    const parameters = mergeRunParameters({
      definitions: plain,
      values: withoutParameterNames({
        values: suppliedParameters,
        names: new Set(secret.map((definition) => definition.name)),
      }),
    });

    const rendered = await renderScenarioContent({
      situation,
      criteria: scenario.criteria,
      parameters,
      declaredNames: definitions.map((definition) => definition.name),
    });
    if (!rendered.ok) {
      // The request that started this run rendered the same text against the
      // same values and accepted it, so reaching here means the scenario or its
      // parameters changed underneath a queued run. There is nothing the run can
      // do with that, and nothing the customer chose that explains it.
      throw new Error(
        `Scenario ${scenarioId} ${rendered.field} could not be rendered against the run's parameters (${rendered.reason})`,
      );
    }

    return {
      config: {
        id: scenario.id,
        name: scenario.name,
        situation: rendered.situation,
        criteria: rendered.criteria,
        labels: scenario.labels,
        maxTurns: scenario.maxTurns ?? undefined,
        minTurns: scenario.minTurns ?? undefined,
        ...scenarioRunKindFields(scenario),
      },
      parameters,
      simulatorModel: scenario.simulatorModel ?? null,
      judgeModel: scenario.judgeModel ?? null,
      traceQuietPeriodMs: scenario.traceQuietPeriodMs ?? null,
      traceWaitTimeoutMs: scenario.traceWaitTimeoutMs ?? null,
      callerVoice: parseCallerVoiceConfig(scenario.callerVoice),
    };
  }

  async fetchProject(projectId: string): Promise<FetchProjectResult> {
    const project = await this.options.projects.findById(projectId);
    if (!project) {
      return { success: false, error: `Project ${projectId} not found` };
    }

    return { success: true, data: { id: project.id } };
  }

  async resolveModel({
    featureKey,
    projectId,
  }: {
    featureKey: string;
    projectId: string;
  }): Promise<string> {
    const resolved = await this.options.modelProviders.findResolvedDefault({
      projectId,
      featureKey,
    });
    if (resolved) {
      return resolved.model;
    }

    // The resolver owns the feature registry: it throws ModelNotConfiguredError
    // with the role and display name filled in, or finds a model the default read missed.
    const resolution = await this.options.modelProviders.resolveModelForFeature({
      projectId,
      featureKey,
    });
    return resolution.model;
  }
}
