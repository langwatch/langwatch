import type {
  MonitorBatchSchedule,
  MonitorPlace,
  MonitorSummary,
} from "@langwatch/monitor-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

/**
 * The monitor listing that trace ingestion reads; a simple repository read for
 * enabled monitors.
 */
export class MonitorCatalogService {
  private constructor(private readonly repository: MonitorRepository) {}

  static create(options: { repository: MonitorRepository }): MonitorCatalogService {
    return new MonitorCatalogService(options.repository);
  }

  getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]> {
    return this.repository.findEnabledOnMessage(projectId);
  }

  /** The batch evaluations the batch clock runs, a page at a time (ADR-261). */
  listBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]> {
    return this.repository.findBatchSchedules(input);
  }

  /** The evaluations the daily checks go through, a page at a time (ADR-283). */
  listOnMessageMonitors(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]> {
    return this.repository.findOnMessagePlaces(input);
  }
}
