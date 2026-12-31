/**
 * What runs on a project's default model when that model is about to shut down.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import {
  type EvaluatorApi,
  runsModelAtLabel,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { TopicApi } from "@langwatch/topic-contract";

import type { DefaultModelUse } from "../rules/model-shutdown-mail-content.rules.ts";
import { shutdownModelOf } from "../rules/model-shutdown-mail.rules.ts";

export interface ModelShutdownDefaultUsePeers {
  readonly modelProviders: Pick<ModelProviderApi, "findResolvedDefault">;
  readonly monitors: Pick<MonitorApi, "list">;
  readonly topics: Pick<TopicApi, "findDefaultEvaluations" | "getClusteringStatus">;
  readonly evaluators: Pick<EvaluatorApi, "findOnDefaultModel">;
}

/** The days a use counts in, epoch milliseconds. */
export type ModelUseWindow = Readonly<{ from: number; to: number }>;
/** The evaluators and monitors that ran in the window, by project. */
export type EvaluatorRuns = ReadonlyMap<string, ReadonlySet<string>>;
type ProjectMonitors = Awaited<ReturnType<MonitorApi["list"]>>;

export class ModelShutdownDefaultUseService {
  static create(peers: ModelShutdownDefaultUsePeers): ModelShutdownDefaultUseService {
    return new ModelShutdownDefaultUseService(peers);
  }

  private constructor(private readonly peers: ModelShutdownDefaultUsePeers) {}

  /** The default models something of the project runs on. */
  async findDefaultUses(read: {
    projectId: string;
    models: readonly string[];
    ran: EvaluatorRuns;
    window: ModelUseWindow;
  }): Promise<DefaultModelUse[]> {
    const { projectId, models } = read;
    const resolve = async (featureKey: string): Promise<string | undefined> => {
      const found = await this.peers.modelProviders.findResolvedDefault({ projectId, featureKey });
      return found && models.includes(found.model) ? found.model : undefined;
    };
    const [judge, topics, embeddings] = await Promise.all([
      resolve("evaluator.create_default"),
      resolve("analytics.topic_clustering_llm"),
      resolve("analytics.topic_clustering_embeddings"),
    ]);
    const onModels = [
      ...new Set([judge, topics, embeddings].filter((model) => model !== undefined)),
    ];
    if (onModels.length === 0) return [];
    const monitors = await this.peers.monitors.list({ projectId });
    const [hasTopicClustering, evaluators] = await Promise.all([
      topics || embeddings ? this.clustersTopics({ ...read, monitors }) : false,
      judge ? this.countOnDefault({ ...read, monitors }) : 0,
    ]);
    return onModels
      .map((model) => ({
        model: shutdownModelOf(model),
        hasTopicClustering: hasTopicClustering && [topics, embeddings].includes(model),
        evaluators: model === judge ? evaluators : 0,
      }))
      .filter((use) => use.hasTopicClustering || use.evaluators > 0);
  }

  /** The evaluators on the default model that ran, or whose version an enabled monitor runs. */
  private async countOnDefault({
    projectId,
    ran,
    monitors,
  }: {
    projectId: string;
    ran: EvaluatorRuns;
    monitors: ProjectMonitors;
  }): Promise<number> {
    const onDefault = await this.peers.evaluators.findOnDefaultModel({ projectId });
    const hasRun = (id: string) => ran.get(projectId)?.has(id) ?? false;
    const running = monitors.filter(
      ({ id, enabled, executionMode }) => enabled && (executionMode === "ON_MESSAGE" || hasRun(id)),
    );
    return onDefault.filter(
      (use) =>
        (use.isLatest && hasRun(use.evaluatorId)) ||
        running.some(
          ({ evaluatorId, evaluatorLabel }) =>
            evaluatorId === use.evaluatorId &&
            runsModelAtLabel({ use, label: evaluatorLabel ?? null }),
        ),
    ).length;
  }

  /** Whether a topic clustering evaluation is on, or the daily clustering ran in the window. */
  private async clustersTopics({
    projectId,
    monitors,
    window,
  }: {
    projectId: string;
    monitors: ProjectMonitors;
    window: ModelUseWindow;
  }): Promise<boolean> {
    const isEvaluated = monitors.some(
      ({ enabled, executionMode, checkType }) =>
        enabled && executionMode === "ON_MESSAGE" && checkType === TOPIC_CLUSTERING_EVALUATOR_TYPE,
    );
    if (isEvaluated) return true;
    const [status, moved] = await Promise.all([
      this.peers.topics.getClusteringStatus({ projectId }),
      this.peers.topics.findDefaultEvaluations({ projectId }),
    ]);
    // An evaluation that took the daily clustering over and is paused clusters nothing.
    const isMoved = moved.some(({ monitorId }) => monitors.some(({ id }) => id === monitorId));
    return !isMoved && status.lastRunAt !== null && status.lastRunAt >= window.from;
  }
}
