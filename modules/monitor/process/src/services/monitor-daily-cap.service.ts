import type { EvaluationOnlineEvaluationCappedEventData } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { fromDate, Temporal } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

const logger = createLogger("langwatch:monitor:daily-cap");

/** The monitor changed between the read and the mark; the delivery is retried on the new row. */
export class MonitorCappedMarkRaceError extends Error {
  constructor(readonly monitorId: string) {
    super(`Monitor ${monitorId} changed while it was being marked capped.`);
    this.name = "MonitorCappedMarkRaceError";
  }
}

/**
 * Marks a monitor stopped by its daily cap or a gateway budget, for the UTC day at most, so
 * every monitor read says so. ADR-275. Spec: modules/monitor/specs/monitor-daily-cap.feature
 */
export class MonitorDailyCapService {
  static create(deps: {
    repository: Pick<MonitorRepository, "findById" | "markCapped">;
  }): MonitorDailyCapService {
    return new MonitorDailyCapService(deps.repository);
  }

  private constructor(
    private readonly repository: Pick<MonitorRepository, "findById" | "markCapped">,
  ) {}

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
    if ((monitor.cappedUntil?.getTime() ?? 0) >= fact.resumesAt) return;

    const marked = await this.repository.markCapped({
      ...key,
      revision: fromDate(monitor.updatedAt),
      until: Temporal.Instant.fromEpochMilliseconds(fact.resumesAt),
    });
    if (!marked) throw new MonitorCappedMarkRaceError(fact.monitorId);
    logger.info(
      { projectId: fact.projectId, monitorId: fact.monitorId, day: fact.day, capUsd: fact.capUsd },
      "marked a monitor stopped by its daily cap or a budget",
    );
  }
}
