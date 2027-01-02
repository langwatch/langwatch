import type {
  EvaluationOnlineEvaluationCappedEventData,
  EvaluationOnlineEvaluationResumedEventData,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { fromDate, Temporal } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

const logger = createLogger("langwatch:monitor:daily-cap");

type MonitorCapRows = Pick<MonitorRepository, "findById" | "markCapped" | "clearCapped">;

/** The monitor changed between the read and the mark; the delivery is retried on the new row. */
export class MonitorCappedMarkRaceError extends Error {
  constructor(readonly monitorId: string) {
    super(`Monitor ${monitorId} changed while it was being marked capped.`);
    this.name = "MonitorCappedMarkRaceError";
  }
}

/**
 * Marks a monitor stopped by its daily cap or a gateway budget, until that limit resets, so
 * every monitor read says so. ADR-275. Spec: modules/monitor/specs/monitor-daily-cap.feature
 */
export class MonitorDailyCapService {
  static create(deps: { repository: MonitorCapRows }): MonitorDailyCapService {
    return new MonitorDailyCapService(deps.repository);
  }

  private constructor(private readonly repository: MonitorCapRows) {}

  /**
   * Idempotent. A fact about a deleted monitor, or about an older revision of it, is ignored; a
   * monitor changed mid-mark throws so the delivery is retried.
   */
  async markCapped(fact: EvaluationOnlineEvaluationCappedEventData): Promise<void> {
    const key = { id: fact.monitorId, projectId: fact.projectId };
    const monitor = await this.repository.findById(key);
    if (!monitor) return;
    if (!fact.budget && monitor.dailyCapUsd !== fact.capUsd) return;
    if (monitor.updatedAt.getTime() !== fact.monitorRevision) return;
    const markedUntil = monitor.cappedUntil?.getTime() ?? 0;
    const isReplaced = markedUntil === fact.replacesUntil;
    if (markedUntil >= fact.resumesAt && !isReplaced) return;

    const marked = await this.repository.markCapped({
      ...key,
      revision: fromDate(monitor.updatedAt),
      until: Temporal.Instant.fromEpochMilliseconds(fact.resumesAt),
      ...(isReplaced ? { replaces: Temporal.Instant.fromEpochMilliseconds(markedUntil) } : {}),
    });
    if (!marked) throw new MonitorCappedMarkRaceError(fact.monitorId);
    logger.info(
      { projectId: fact.projectId, monitorId: fact.monitorId, day: fact.day, capUsd: fact.capUsd },
      "marked a monitor stopped by its daily cap or a budget",
    );
  }
  /** Idempotent. A monitor changed or stopped again since keeps the mark it has. */
  async clearCapped(fact: EvaluationOnlineEvaluationResumedEventData): Promise<void> {
    const { projectId, monitorId } = fact;
    const cleared = await this.repository.clearCapped({
      id: monitorId,
      projectId,
      revision: Temporal.Instant.fromEpochMilliseconds(fact.monitorRevision),
      until: Temporal.Instant.fromEpochMilliseconds(fact.cappedUntil),
    });
    if (cleared) logger.info({ projectId, monitorId }, "a stopped monitor runs again");
  }
}
