import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { nowEpochMs } from "@langwatch/time";
import type { TopicWindowClusteringResult } from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { BatchWindow } from "../../../rules/evaluation-batch.rules.ts";
import { TOPIC_WINDOW_FAILED } from "../../../rules/evaluation-topic-clustering.rules.ts";
import { spendDayOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationConfirmedOrganizationService } from "../../execution/services/evaluation-confirmed-organization.service.ts";
import type { EvaluationCostService } from "../../execution/services/evaluation-cost.service.ts";
import type { EvaluationModelCascadeService } from "../../execution/services/evaluation-model-cascade.service.ts";
import type { OnlineEvaluationBudgetService } from "../../execution/services/online-evaluation-budget.service.ts";

const EMBEDDINGS_FEATURE_KEY = "analytics.topic_clustering_embeddings";
const NAMING_FEATURE_KEY = "analytics.topic_clustering_llm";

/** A topic clustering window's grouping failed; its window record reads the cause's reason. */
export class TopicWindowFailedError extends Error {
  constructor(readonly failure: unknown) {
    super(failure instanceof Error ? failure.message : String(failure));
    this.name = TOPIC_WINDOW_FAILED;
  }
}

/** A topic clustering window's item, held until the whole window is grouped, and its text. */
export type TopicItem = Readonly<{ item: ExecuteEvaluationCommandData; text: string }>;
type TopicAnswer = NonNullable<NonNullable<ExecuteEvaluationCommandData["batch"]>["topic"]>;
type Answers = { kind: "answered"; answers: (TopicAnswer | undefined)[] } | { kind: "capped" };

type EvaluationBatchTopicsDeps = Readonly<{
  budgets: Pick<OnlineEvaluationBudgetService, "check">;
  costs: Pick<EvaluationCostService, "recordCost">;
  confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
  topics: EvaluationTopics;
  /** The project's embeddings and naming models, whose providers' budgets are asked. */
  models: Pick<EvaluationModelCascadeService, "findModelToCall">;
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
}>;

/**
 * Groups a topic clustering window's items once and sends each with its topic. The window's cost
 * is one cost row under a key the window fixes; its calls are charged to the evaluation's day as
 * they answer. A first window with too few texts sends each item skipped. ADR-262.
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
export class EvaluationBatchTopicsService {
  static create(deps: EvaluationBatchTopicsDeps): EvaluationBatchTopicsService {
    return new EvaluationBatchTopicsService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchTopicsDeps) {}

  async send({
    monitor,
    window,
    items,
    onSent,
  }: {
    monitor: MonitorWithEvaluator;
    window: BatchWindow;
    items: readonly TopicItem[];
    onSent: (sent: number) => void;
  }): Promise<{ sent: number; capped: boolean }> {
    const withText = items.filter(({ text }) => text.length > 0);
    const answers = await this.answersOf({ monitor, window, items: withText });
    if (answers.kind === "capped") return { sent: 0, capped: true };
    const byItem = new Map(withText.map((item, index) => [item, answers.answers[index]]));
    let sent = 0;
    for (const item of items) {
      const topic = byItem.has(item) ? byItem.get(item) : { kind: "no_text" as const };
      // No topic leaves the item to its run, which records why it was skipped.
      const batch = topic ? { ...item.item.batch!, topic } : item.item.batch;
      await this.deps.dispatch({ ...item.item, ...(batch ? { batch } : {}) });
      sent += 1;
      onSent(sent);
    }
    return { sent, capped: false };
  }

  /** Each item's topic from one grouping call, unless the evaluation's cap or a budget is spent. */
  private async answersOf({
    monitor,
    window,
    items,
  }: {
    monitor: MonitorWithEvaluator;
    window: BatchWindow;
    items: readonly TopicItem[];
  }): Promise<Answers> {
    if (items.length === 0) return { kind: "answered", answers: [] };
    const { projectId } = monitor;
    // An organization nobody confirmed is skipped by each item's run, before any paid call.
    if (!(await this.deps.confirmedOrganization.allowsUnattendedSpend({ projectId }))) {
      return { kind: "answered", answers: items.map(() => undefined) };
    }
    const operationKey = `${projectId}:topics:${monitor.id}:${window.endMs}`;
    const first = items[0]!.item;
    if (await this.isStopped({ data: first, monitor })) return { kind: "capped" };
    const { day } = spendDayOf(nowEpochMs());
    let clustered: TopicWindowClusteringResult;
    try {
      clustered = await this.deps.topics.clusterWindow({
        projectId,
        monitorId: monitor.id,
        monitorName: monitor.name,
        seed: `${monitor.id}:${window.endMs}`,
        texts: items.map(({ text }) => text),
      });
    } catch (error) {
      throw new TopicWindowFailedError(error);
    }
    await this.recordCost({ day, operationKey, first, costUsd: clustered.costUsd });
    if (clustered.kind === "failed") throw new TopicWindowFailedError(clustered.error);
    if (clustered.kind === "too_few_texts") {
      const { count, minimum } = clustered;
      return {
        kind: "answered",
        answers: items.map(() => ({ kind: "too_few_texts", count, minimum })),
      };
    }
    const costUsd = clustered.costUsd === null ? null : clustered.costUsd / items.length;
    return {
      kind: "answered",
      answers: items.map((_, index) => ({
        kind: "topic",
        name: clustered.assignments[index] ?? null,
        costUsd,
      })),
    };
  }

  /** Whether a budget stops the window, asked with both models it may call. */
  private async isStopped({
    data,
    monitor,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
  }): Promise<boolean> {
    const { embeddings, naming } = await this.modelsToCall({ projectId: monitor.projectId });
    const answer = await this.deps.budgets.check({
      data,
      monitor,
      ...(embeddings ? { model: embeddings } : {}),
      ...(naming ? { otherModels: [naming] } : {}),
    });
    return answer.kind === "stopped";
  }

  /** The models the grouping would call; a lookup that fails is the grouping's failure. */
  private async modelsToCall({ projectId }: { projectId: string }) {
    try {
      const [embeddings, naming] = await Promise.all([
        this.deps.models.findModelToCall({ projectId, featureKey: EMBEDDINGS_FEATURE_KEY }),
        this.deps.models.findModelToCall({ projectId, featureKey: NAMING_FEATURE_KEY }),
      ]);
      return { embeddings, naming };
    } catch (error) {
      throw new TopicWindowFailedError(error);
    }
  }

  /** Writes the window's cost once; a window that spent nothing writes none. */
  private async recordCost({
    day,
    operationKey,
    first,
    costUsd,
  }: {
    day: string;
    operationKey: string;
    first: ExecuteEvaluationCommandData;
    costUsd: number | null;
  }): Promise<void> {
    if (!costUsd) return;
    const record = () =>
      this.deps.costs.recordCost({
        projectId: first.tenantId,
        isGuardrail: false,
        evaluatorName: first.evaluatorName ?? first.evaluatorType,
        evaluatorId: first.evaluatorId,
        traceId: first.traceId,
        idempotencyKey: operationKey,
        amount: costUsd,
        currency: "USD",
        capDay: day,
      });
    await record().catch(record);
  }
}
