import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { TopicWindowClusteringResult } from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { BatchWindow } from "../../../rules/evaluation-batch.rules.ts";
import { TOPIC_WINDOW_FAILED } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationConfirmedOrganizationService } from "../../execution/services/evaluation-confirmed-organization.service.ts";
import type { EvaluationCostService } from "../../execution/services/evaluation-cost.service.ts";
import type {
  DailyCapHold,
  EvaluationDailyCapService,
} from "../../execution/services/evaluation-daily-cap.service.ts";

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
  dailyCap: Pick<EvaluationDailyCapService, "hold" | "settle" | "release">;
  costs: Pick<EvaluationCostService, "recordCost">;
  confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
  topics: EvaluationTopics;
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
}>;

/**
 * Groups a topic clustering window's items once and sends each with its topic. The window's cost
 * is one cost row under a key the window fixes, counted once against the daily cap. A first window
 * with too few texts sends each item skipped. ADR-262.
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

  /** Each item's topic from one grouping call, held against the cap; a failure releases it. */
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
    const hold = await this.deps.dailyCap.hold({
      data: { ...first, evaluationId: `topics:${monitor.id}:${window.endMs}` },
      monitor,
      spendId: `evaluation-cost:${operationKey}`,
    });
    if (hold.kind === "capped") return { kind: "capped" };
    let clustered: TopicWindowClusteringResult;
    try {
      clustered = await this.deps.topics.clusterWindow({
        projectId,
        monitorId: monitor.id,
        seed: `${monitor.id}:${window.endMs}`,
        texts: items.map(({ text }) => text),
      });
    } catch (error) {
      await this.deps.dailyCap.release(hold);
      throw new TopicWindowFailedError(error);
    }
    await this.count({ hold, operationKey, first, costUsd: clustered.costUsd });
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

  /** Writes the window's cost once, then counts it against the day; nothing spent releases. */
  private async count({
    hold,
    operationKey,
    first,
    costUsd,
  }: {
    hold: SpendingHold;
    operationKey: string;
    first: ExecuteEvaluationCommandData;
    costUsd: number | null;
  }): Promise<void> {
    if (!costUsd) {
      await this.deps.dailyCap.release(hold);
      return;
    }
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
        capDay: hold.kind === "held" ? hold.key.day : hold.day,
      });
    // The money is spent either way, so the day counts it even when the ledger stays down.
    try {
      await record().catch(record);
    } finally {
      await this.deps.dailyCap.settle({ hold, costUsd });
    }
  }
}

/** A hold that lets the window spend, which always names the day its cost row is counted on. */
type SpendingHold = Exclude<DailyCapHold, { kind: "capped" }>;
