import { EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import type {
  FailureReason,
  OnlineEvaluationBatchItems,
  OnlineEvaluationResultsRepository,
} from "../../../repositories/online-evaluation-results.repository.ts";
import { isNotRunSkipReason } from "../../../rules/evaluation-backfill.rules.ts";
import { countsLatestPerConversation } from "../../../rules/evaluation-conversation.rules.ts";

const logger = createLogger("langwatch:evaluation:online-evaluation-skip-reasons");

/** The list waits this long in all for skip reasons, then answers with those it has. */
const SKIP_REASONS_TIMEOUT_MS = 1_500;
const SKIP_REASON_READS_AT_ONCE = 4;
/** Reasons read per evaluation, so one that is not the most common is still found. */
const SKIP_REASONS_READ = 10;

/** Whether the evaluation could not run at all, whatever its trace held. */
const couldNotRun = ({ skipCode }: FailureReason): boolean =>
  skipCode !== undefined &&
  (isNotRunSkipReason(skipCode) || skipCode === EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON);

type ListedMonitor = Awaited<ReturnType<MonitorApi["list"]>>[number];

/** How a results read counts batch items; empty when no batch window ended in its range. */
export type BatchItemsField = Readonly<{ batchItems?: OnlineEvaluationBatchItems }>;

type OnlineEvaluationSkipReasonsDeps = Readonly<{
  repository: Pick<OnlineEvaluationResultsRepository, "findFailureReasons">;
  timeoutMs?: number;
}>;

/**
 * Why evaluations that judged nothing skipped their runs, for the online evaluations list.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
export class OnlineEvaluationSkipReasonsService {
  static create(deps: OnlineEvaluationSkipReasonsDeps): OnlineEvaluationSkipReasonsService {
    return new OnlineEvaluationSkipReasonsService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationSkipReasonsDeps) {}

  /**
   * Why each evaluation that judged nothing skipped its runs, by monitor id: why it could not run
   * at all, else the most common reason. A few reads at a time under one deadline, so a slow read
   * costs its reason and never the list.
   */
  async findTop({
    projectId,
    window,
    batchItems,
    monitors,
  }: {
    projectId: string;
    window: { start: number; end: number };
    batchItems: BatchItemsField;
    monitors: readonly ListedMonitor[];
  }): Promise<ReadonlyMap<string, FailureReason>> {
    const reasons = new Map<string, FailureReason>();
    if (monitors.length === 0) return reasons;
    const waiting = [...monitors];
    let isOver = false;
    const readWaiting = async (): Promise<void> => {
      const monitor = isOver ? undefined : waiting.shift();
      if (!monitor) return;
      const reason = await this.findTopOf({ projectId, window, batchItems, monitor });
      if (reason !== null) reasons.set(monitor.id, reason);
      await readWaiting();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        isOver = true;
        logger.warn({ projectId }, "the skip reasons were not all read in time");
        resolve();
      }, this.deps.timeoutMs ?? SKIP_REASONS_TIMEOUT_MS);
    });
    const reads = Promise.all(Array.from({ length: SKIP_REASON_READS_AT_ONCE }, readWaiting));
    await Promise.race([reads, deadline]);
    clearTimeout(timer);
    return reasons;
  }

  private async findTopOf({
    projectId,
    window,
    batchItems,
    monitor,
  }: {
    projectId: string;
    window: { start: number; end: number };
    batchItems: BatchItemsField;
    monitor: ListedMonitor;
  }): Promise<FailureReason | null> {
    const reasons = await this.deps.repository
      .findFailureReasons({
        tenantId: projectId,
        startMs: window.start,
        endMs: window.end,
        monitorId: monitor.id,
        limit: SKIP_REASONS_READ,
        byConversation: countsLatestPerConversation(monitor),
        ...batchItems,
      })
      .catch((error: unknown) => {
        logger.warn({ error, monitorId: monitor.id }, "could not read the skip reason");
        return [];
      });
    const skipped = reasons.filter((reason) => reason.status === "skipped");
    return skipped.find(couldNotRun) ?? skipped[0] ?? null;
  }
}
