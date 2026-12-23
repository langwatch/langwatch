/**
 * models.shutdown_usage (ADR-202): what is saved on a model its provider shut down or is about to,
 * per model, each count from the module that owns the rows.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  type ModelProviderApi,
  modelsShutDownWithin,
  SHUTDOWN_NOTICE_DAYS,
} from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";

type ModelShutdownReadsDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "countByModel">;
  monitors: Pick<MonitorApi, "countByOwnModel">;
  prompts: Pick<PromptApi, "countByModel">;
  workflows: Pick<WorkflowApi, "countByModel">;
  modelProviders: Pick<ModelProviderApi, "countDefaultsByModel">;
  projects: Pick<ProjectApi, "listNamesByIds">;
}>;

/** Project ids one read of their organizations asks for. */
const PROJECT_IDS_PER_READ = 1000;

export class StaffAccessModelShutdownReadsService {
  private constructor(private readonly deps: ModelShutdownReadsDeps) {}

  static create(deps: ModelShutdownReadsDeps): StaffAccessModelShutdownReadsService {
    return new StaffAccessModelShutdownReadsService(deps);
  }

  async shutdownUsage({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"models.shutdown_usage">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"models.shutdown_usage">> {
    const shutdowns = modelsShutDownWithin({
      days: input.withinDays ?? SHUTDOWN_NOTICE_DAYS,
      today: at.toString().slice(0, 10),
    });
    const models = shutdowns.map(({ modelId }) => modelId);
    const [evaluators, monitors, prompts, workflows, defaults] = await Promise.all([
      this.deps.evaluators.countByModel({ models }),
      this.deps.monitors.countByOwnModel({ models }),
      this.deps.prompts.countByModel({ models }),
      this.deps.workflows.countByModel({ models }),
      this.deps.modelProviders.countDefaultsByModel({ models }),
    ]);
    const inProjects = [...evaluators, ...monitors, ...prompts, ...workflows];
    const organizationOf = await this.organizationsOf({
      projectIds: [...new Set(inProjects.map((row) => row.projectId))],
    });
    const rows = shutdowns.flatMap(({ modelId, date, isShutDown }) => {
      const ofModel = (row: { model: string }) => row.model === modelId;
      const projectIds = new Set(inProjects.filter(ofModel).map((row) => row.projectId));
      const configs = defaults.filter(ofModel);
      if (projectIds.size === 0 && configs.length === 0) return [];
      const organizationIds = new Set([
        ...configs.map((row) => row.organizationId),
        ...[...projectIds].flatMap((projectId) => organizationOf.get(projectId) ?? []),
      ]);
      return [
        {
          model: modelId,
          shutdownDate: date,
          isShutDown,
          evaluators: sumOf(evaluators.filter(ofModel).map((row) => row.evaluators)),
          monitorsWithoutEvaluator: sumOf(monitors.filter(ofModel).map((row) => row.monitors)),
          prompts: sumOf(prompts.filter(ofModel).map((row) => row.prompts)),
          workflows: sumOf(workflows.filter(ofModel).map((row) => row.workflows)),
          defaultConfigs: sumOf(configs.map((row) => row.configs)),
          projects: projectIds.size,
          organizations: organizationIds.size,
        },
      ];
    });
    return pageOf({
      rows,
      keyOf: (row) => `${row.shutdownDate} ${row.model}`,
      name: "models.shutdown_usage",
      ...pageInputOf(input),
    });
  }

  /** Each project's organization; a project deleted since has none. */
  private async organizationsOf({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, string>> {
    const organizations = new Map<string, string>();
    for (let start = 0; start < projectIds.length; start += PROJECT_IDS_PER_READ) {
      const page = projectIds.slice(start, start + PROJECT_IDS_PER_READ);
      const projects = await this.deps.projects.listNamesByIds({ projectIds: page });
      for (const project of projects) organizations.set(project.id, project.organizationId);
    }
    return organizations;
  }
}

const sumOf = (counts: readonly number[]): number =>
  counts.reduce((total, count) => total + count, 0);
