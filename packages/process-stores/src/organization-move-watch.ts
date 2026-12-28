/**
 * Follows the record of the organizations this process holds a staged route for, and reports what
 * it follows. Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { hostname } from "node:os";
import process from "node:process";

import type { OrganizationMoves } from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import type { OrganizationMoveRecords } from "./organization-move-records.ts";

/** A process that serves, as both the serving roster and its reports on a move name it. */
export function servingProcessId({ role }: { role: string }): string {
  return `${hostname()}:${process.pid}:${role}`;
}

/** Between two reads of the record: how long a process may be behind it. */
const READ_EVERY_MS = 1_000;
/** While a move runs, a held or closed organization is asked for more often. */
const READ_EVERY_WHILE_MOVING_MS = 250;

const logger = createLogger("langwatch:clickhouse:organization-moves");

export class OrganizationMoveWatch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isStopped = false;
  private isFailing = false;
  private isHoldingUnread = false;
  private readonly reported = new Map<string, string>();
  private readonly first: Promise<void>;

  private constructor(
    private readonly options: {
      moves: OrganizationMoves;
      records: OrganizationMoveRecords;
      processId: string;
    },
  ) {
    this.first = this.look();
  }

  /** Starts reading at once, and never where no organization of this process can move. */
  static start(options: {
    moves: OrganizationMoves;
    records: OrganizationMoveRecords;
    processId: string;
  }): OrganizationMoveWatch | undefined {
    if (options.moves.organizationIds().length === 0) return undefined;
    return new OrganizationMoveWatch(options);
  }

  /** Settles once the first read has answered or failed, so a process can wait before it serves. */
  firstLook(): Promise<void> {
    return this.first;
  }

  stop(): void {
    this.isStopped = true;
    clearTimeout(this.timer);
  }

  /** One read and its reports; a failure keeps the last state, and the next look tries again. */
  private async look(): Promise<void> {
    const { moves, records } = this.options;
    let isMoving = false;
    try {
      const states = await records.read({ organizationIds: moves.organizationIds() });
      moves.follow({ states });
      this.sayReadAgain();
      isMoving = states.some(
        (state) => state.phase !== "open" || (state.writeDatabase ?? state.writeRole) !== null,
      );
      await this.report();
      this.isFailing = false;
    } catch (error) {
      // Once per outage: the look runs each second.
      if (!this.isFailing) {
        logger.warn({ error }, "The record of moving organizations was not read; keeping the last");
      }
      this.isFailing = true;
      this.sayWhyWritesWait(error);
    }
    if (this.isStopped) return;
    this.timer = setTimeout(
      () => void this.look(),
      isMoving ? READ_EVERY_WHILE_MOVING_MS : READ_EVERY_MS,
    );
    this.timer.unref();
  }

  /** Once per outage, when this process begins to hold writes because Postgres does not answer. */
  private sayWhyWritesWait(error: unknown): void {
    const records = this.options.moves.unreadRecords();
    if (this.isHoldingUnread || records.length === 0) return;
    this.isHoldingUnread = true;
    logger.error(
      { error, records },
      "ClickHouse writes wait: Postgres did not say in time which organizations move between " +
        "servers. They go on by themselves once Postgres answers",
    );
  }

  private sayReadAgain(): void {
    if (!this.isHoldingUnread) return;
    this.isHoldingUnread = false;
    logger.info("The record of moving organizations was read again: ClickHouse writes go on");
  }

  /** Writes a report only when it says something new; a move that never began is not reported. */
  private async report(): Promise<void> {
    const { moves, records, processId } = this.options;
    for (const report of moves.reports()) {
      const said = `${report.number}:${report.earlierWrites}`;
      if (report.number === 0 || this.reported.get(report.organizationId) === said) continue;
      await records.report({ processId, report });
      this.reported.set(report.organizationId, said);
    }
  }
}
