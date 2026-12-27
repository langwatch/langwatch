import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { GithubApi } from "@langwatch/github-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { rung, whereCounted, windowed } from "../rules/usage-report-figures.rules.ts";
import type { UsageReportCountService } from "./usage-report-count.service.ts";

/** Every module whose figures are rows in Postgres, asked through its own `countUsage`. */
export interface UsageReportStoredPeers {
  readonly organizations: Pick<OrganizationApi, "countUsage">;
  readonly projects: Pick<ProjectApi, "countUsage">;
  readonly datasets: Pick<DatasetApi, "countUsage">;
  readonly annotations: Pick<AnnotationApi, "countUsage">;
  readonly monitors: Pick<MonitorApi, "countUsage">;
  readonly experiments: Pick<ExperimentApi, "countUsage">;
  readonly prompts: Pick<PromptApi, "countUsage">;
  readonly workflows: Pick<WorkflowApi, "countUsage">;
  readonly automations: Pick<AutomationApi, "countUsage">;
  readonly github: Pick<GithubApi, "countUsage">;
  readonly langy: Pick<LangyApi, "countUsage">;
  readonly dashboards: Pick<DashboardApi, "countUsage">;
  readonly modelProviders: Pick<ModelProviderApi, "countUsage">;
}

/** What one report counts over, and where its failed counts are written down. */
export interface UsageReportScope {
  readonly organizationIds: readonly string[];
  readonly projectIds: readonly string[];
  readonly counts: UsageReportCountService;
}

/** The part of the usage report the relational owners hold. */
export class UsageReportStoredService {
  private constructor(private readonly peers: UsageReportStoredPeers) {}

  static create(peers: UsageReportStoredPeers): UsageReportStoredService {
    return new UsageReportStoredService(peers);
  }

  /** What the relational owners hold: windowed figures, lifetime totals and the ladder. */
  async collect(scope: UsageReportScope): Promise<Record<string, unknown>> {
    const [measured, built, setUp] = await Promise.all([
      this.measured(scope),
      this.built(scope),
      this.setUp(scope),
    ]);
    return { ...measured, ...built, ...setUp };
  }

  /** What they measure quality with: datasets, annotations, monitors, experiments and prompts. */
  private async measured({
    projectIds,
    counts,
  }: UsageReportScope): Promise<Record<string, unknown>> {
    const { peers } = this;
    const [datasets, annotations, monitors, experiments, prompts] = await Promise.all([
      counts.findWindows({
        count: "datasets",
        read: (since) => peers.datasets.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "annotations",
        read: (since) => peers.annotations.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "monitors",
        read: (since) => peers.monitors.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "experiments",
        read: (since) => peers.experiments.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "prompts",
        read: (since) => peers.prompts.countUsage({ projectIds, ...since }),
      }),
    ]);

    return {
      ...windowed("annotations", annotations, (count) => count.annotations),
      ...windowed("batch_evaluations", datasets, (count) => count.batchEvaluations),
      ...windowed("datasets", datasets, (count) => count.datasets),
      ...windowed("dataset_records", datasets, (count) => count.datasetRecords),
      ...windowed("experiments", experiments, (count) => count.experiments),
      ...windowed("prompts", prompts, (count) => count.prompts),
      ...windowed("monitors", monitors, (count) => count.monitors),
      ...whereCounted(annotations.lifetime, (count) => ({
        annotationQueues: count.annotationQueues,
        annotationQueueItems: count.annotationQueueItems,
        annotationScores: count.annotationScores,
        ...rung("first_annotation_at", count.firstAnnotationAt),
      })),
      ...whereCounted(datasets.lifetime, (count) => ({
        ...rung("first_dataset_at", count.firstDatasetAt),
        ...rung("first_evaluation_at", count.firstBatchEvaluationAt),
      })),
      ...whereCounted(monitors.lifetime, (count) => rung("first_monitor_at", count.firstMonitorAt)),
      ...whereCounted(prompts.lifetime, (count) => rung("first_prompt_at", count.firstPromptAt)),
      ...whereCounted(experiments.lifetime, (count) =>
        rung("first_experiment_at", count.firstExperimentAt),
      ),
    };
  }

  /** What they build and run: workflows, automations, Langy and the pull requests it follows. */
  private async built(scope: UsageReportScope): Promise<Record<string, unknown>> {
    const { peers } = this;
    const { projectIds, organizationIds, counts } = scope;
    const [workflows, automations, langy, pullRequests] = await Promise.all([
      counts.findWindows({
        count: "workflows",
        read: (since) => peers.workflows.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "automations",
        read: (since) => peers.automations.countUsage({ projectIds, ...since }),
      }),
      counts.findWindows({
        count: "langy",
        read: (since) => peers.langy.countUsage({ projectIds, ...since }),
      }),
      // Windowed on the day a pull request was opened, not the day it was noticed.
      counts.findWindows({
        count: "pull_requests",
        read: (since) => peers.github.countUsage({ organizationIds, ...since }),
      }),
    ]);

    return {
      ...windowed("workflows", workflows, (count) => count.workflows),
      ...windowed("triggers", automations, (count) => count.triggers),
      ...windowed("pull_requests", pullRequests, (count) => count.pullRequests),
      ...windowed("langy_turns", langy, (count) => count.turns),
      ...windowed("langy_active_users", langy, (count) => count.activeUsers),
      ...whereCounted(workflows.lifetime, (count) =>
        rung("first_workflow_at", count.firstWorkflowAt),
      ),
      ...whereCounted(automations.lifetime, (count) =>
        rung("first_trigger_at", count.firstTriggerAt),
      ),
      ...whereCounted(langy.lifetime, (count) => rung("first_langy_turn_at", count.firstTurnAt)),
    };
  }

  /** How far the install is set up: projects, members, dashboards and model providers. */
  private async setUp({
    projectIds,
    organizationIds,
    counts,
  }: UsageReportScope): Promise<Record<string, unknown>> {
    const { peers } = this;
    const [projects, recentProjects, organizations, dashboards, modelProviders] = await Promise.all(
      [
        counts.find({
          count: "projects",
          read: () => peers.projects.countUsage({ organizationIds }),
        }),
        counts.find({
          count: "projects_28d",
          read: () => peers.projects.countUsage({ organizationIds, since: counts.twentyEightDays }),
        }),
        counts.find({
          count: "organizations",
          read: () => peers.organizations.countUsage({ organizationIds }),
        }),
        counts.find({
          count: "dashboards",
          read: () => peers.dashboards.countUsage({ projectIds }),
        }),
        counts.find({
          count: "model_providers",
          read: () => peers.modelProviders.countUsage({ organizationIds }),
        }),
      ],
    );

    return {
      ...whereCounted(dashboards, (count) => ({ customGraphs: count.builderCharts })),
      ...whereCounted(projects, (count) => rung("first_project_at", count.firstProjectAt)),
      ...whereCounted(organizations, (count) =>
        rung("first_member_at", count.secondMemberJoinedAt),
      ),
      ...whereCounted(modelProviders, (count) =>
        rung("first_model_provider_at", count.firstModelProviderAt),
      ),
      ...whereCounted(recentProjects, (count) => ({
        active_projects_28d: count.updatedProjects,
      })),
    };
  }
}
