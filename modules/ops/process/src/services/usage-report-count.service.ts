import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";

import type { Windowed } from "../rules/usage-report-figures.rules.ts";

const logger = createLogger("langwatch:ops:usage-report-collection");

const DAY_MS = 24 * 60 * 60 * 1000;

interface CountRead<T> {
  /** What the log and the checkup row call the count, should it fail. */
  readonly count: string;
  readonly read: () => Promise<T>;
}

interface WindowedRead<T> {
  readonly count: string;
  readonly read: (since: { since?: number }) => Promise<T>;
}

/** The counts of one report: every answer, and the name of each count that gave none. */
export class UsageReportCountService {
  readonly sevenDays: number;
  readonly twentyEightDays: number;
  private readonly lost = new Set<string>();
  private isClickHouseUnreachable = false;

  private constructor(at: number) {
    this.sevenDays = at - 7 * DAY_MS;
    this.twentyEightDays = at - 28 * DAY_MS;
  }

  static create({ at }: { at: number }): UsageReportCountService {
    return new UsageReportCountService(at);
  }

  /** The one answer, or none where the count failed: the report then goes without its figures. */
  async find<T>({ count, read }: CountRead<T>): Promise<T[]> {
    try {
      return [await read()];
    } catch (error) {
      // The name only: a store's error text can quote the query and its values.
      const errorName = error instanceof Error ? error.name : typeof error;
      logger.warn({ count, errorName }, "a count failed and was left out of the usage report");
      this.lost.add(count);
      this.isClickHouseUnreachable ||= isClickHouseUnavailable(error);
      return [];
    }
  }

  /**
   * A count held in ClickHouse. Once ClickHouse did not answer one, the rest are lost without
   * asking: each would wait out its own time limit in turn.
   */
  async findInClickHouse<T>({ count, read }: CountRead<T>): Promise<T[]> {
    if (!this.isClickHouseUnreachable) return this.find({ count, read });
    logger.warn({ count }, "ClickHouse did not answer, so this count was not asked");
    this.lost.add(count);
    return [];
  }

  async findWindows<T>({ count, read }: WindowedRead<T>): Promise<Windowed<T>> {
    const [lifetime, sevenDays, twentyEightDays] = await Promise.all([
      this.find({ count, read: () => read({}) }),
      this.find({ count: `${count}_7d`, read: () => read({ since: this.sevenDays }) }),
      this.find({ count: `${count}_28d`, read: () => read({ since: this.twentyEightDays }) }),
    ]);
    return { lifetime, sevenDays, twentyEightDays };
  }

  /** The same three stretches from ClickHouse, each asked once the one before has answered. */
  async findWindowsInClickHouse<T>({ count, read }: WindowedRead<T>): Promise<Windowed<T>> {
    const lifetime = await this.findInClickHouse({ count, read: () => read({}) });
    const sevenDays = await this.findInClickHouse({
      count: `${count}_7d`,
      read: () => read({ since: this.sevenDays }),
    });
    const twentyEightDays = await this.findInClickHouse({
      count: `${count}_28d`,
      read: () => read({ since: this.twentyEightDays }),
    });
    return { lifetime, sevenDays, twentyEightDays };
  }

  /** Each count that gave no answer, named once whatever stretch of it was lost. */
  getLostCounts(): string[] {
    return [...new Set([...this.lost].map((count) => count.replace(/_(7|28)d$/, "")))].toSorted();
  }
}

/**
 * The refusal for a ClickHouse that did not answer. Each count has a time limit under the client's
 * own wait (`COUNT_SETTINGS`), so a slow one fails with ClickHouse's time limit error instead.
 */
function isClickHouseUnavailable(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "clickhouse_unavailable";
}
