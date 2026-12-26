/**
 * Reads the person's stored insights for a daily run: those a finding may repeat, and how many
 * the run filed itself. Both read as deep as the person's inbox does.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { InsightEntry } from "@langwatch/insight-contract";
import { createLogger } from "@langwatch/observability";

import type { InsightRepository } from "../repositories/insight.repository.ts";
import { isBoardCheckCard } from "../rules/insight-board-check.rules.ts";
import { insightIdsFiledByRun, type RunFiledCount } from "../rules/insight-daily-run.rules.ts";

/** The daily run's own logger name: its lines read as one run's, whichever service writes them. */
const logger = createLogger("langwatch:insight:daily-run");

/** As many of the person's newest insights as their inbox reads. */
const OPEN_INSIGHTS_READ_LIMIT = 500;

type InsightDailyRunInsightsMembers = Readonly<{
  insights: Pick<InsightRepository, "findForReader">;
}>;

type InsightReader = Readonly<{ projectId: string; userId: string }>;

export class InsightDailyRunInsightsService {
  private constructor(private readonly members: InsightDailyRunInsightsMembers) {}

  static create(members: InsightDailyRunInsightsMembers): InsightDailyRunInsightsService {
    return new InsightDailyRunInsightsService(members);
  }

  /**
   * The person's newest insights in the project, with their own state on each. The board check's
   * cards are left out: Langy could renew one, and write its own words over it.
   */
  async findRenewable({ projectId, userId }: InsightReader): Promise<InsightEntry[]> {
    const entries = await this.newestOf({ projectId, userId });
    return entries.filter((entry) => !isBoardCheckCard(entry));
  }

  /**
   * Counts what the run filed on every attempt: the stored insights its ids name, and the ones
   * this attempt filed, which may not be stored yet. A delivery the outbox refunds keeps its
   * attempt number, so no attempt is known to be the first: unread, the count is not known.
   */
  async countFiled({
    projectId,
    userId,
    scheduleId,
    runId,
    filed,
  }: InsightReader &
    Readonly<{
      scheduleId: string;
      runId: string;
      /** The insights this attempt filed. */
      filed: ReadonlySet<string>;
    }>): Promise<RunFiledCount> {
    try {
      const entries = await this.newestOf({ projectId, userId });
      const stored = insightIdsFiledByRun({ entries, run: { scheduleId, runId } });
      return { filedCount: new Set([...stored, ...filed]).size };
    } catch (error) {
      logger.warn({ error, projectId, runId }, "could not count what a daily run filed");
      return { filedCount: filed.size, isFiledCountUnknown: true };
    }
  }

  private newestOf({ projectId, userId }: InsightReader): Promise<InsightEntry[]> {
    const limit = OPEN_INSIGHTS_READ_LIMIT;
    return this.members.insights.findForReader({ projectId, userId, limit });
  }
}
