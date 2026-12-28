import type { InsightDailyRun, InsightDailyRunSetting } from "@langwatch/insight-contract";

import { insightBoardPointerId } from "../../rules/insight-daily-run.rules.ts";
import {
  byNewestRun,
  byOnThenId,
  dailyRunFromState,
  dailyRunSettingFromState,
  decidedScheduleFromState,
  type InsightDecidedSchedule,
  type InsightOnSchedule,
  onScheduleFromState,
} from "../../rules/insight-daily-schedule-row.rules.ts";
import {
  type InsightRunInFlightState,
  NO_RUN_STARTED,
} from "../../rules/insight-run-in-flight.rules.ts";
import type { InsightDailyScheduleRepository } from "../insight-daily-schedule.repository.ts";
import { InsightMemoryStore } from "./insight-memory.store.ts";

/** The memory twin of `PrismaInsightDailyScheduleRepository`, over the same folded rows. */
export class MemoryInsightDailyScheduleRepository implements InsightDailyScheduleRepository {
  private constructor(private readonly rows: InsightMemoryStore) {}

  static create({ rows }: { rows: InsightMemoryStore }): MemoryInsightDailyScheduleRepository {
    return new MemoryInsightDailyScheduleRepository(rows);
  }

  async findForUser({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InsightDailyRun[]> {
    const prefix = `${projectId}:`;
    return [...this.rows.schedules.entries()]
      .filter(([key, row]) => key.startsWith(prefix) && row.state.userId === userId)
      .map(([key, row]) =>
        dailyRunFromState({
          id: key.slice(prefix.length),
          state: row.state,
          started: this.startedOf(key),
        }),
      )
      .toSorted(byNewestRun);
  }

  async findSetting({
    projectId,
    userId,
    scheduleId,
  }: {
    projectId: string;
    userId: string;
    scheduleId: string;
  }): Promise<InsightDailyRunSetting[]> {
    const key = InsightMemoryStore.scheduleKey({ projectId, scheduleId });
    const row = this.rows.schedules.get(key);
    if (!row || row.state.userId !== userId) return [];
    return [dailyRunSettingFromState(row.state, this.startedOf(key))];
  }

  async findOnPage({
    afterId,
    take,
  }: {
    afterId: string | null;
    take: number;
  }): Promise<InsightOnSchedule[]> {
    return this.everyRow()
      .flatMap((row) => onScheduleFromState(row))
      .filter(({ scheduleId }) => afterId === null || scheduleId > afterId)
      .toSorted((a, b) => (a.scheduleId < b.scheduleId ? -1 : 1))
      .slice(0, take);
  }

  async findOnInProject({
    projectId,
    userId,
  }: {
    projectId: string;
    userId?: string;
  }): Promise<InsightOnSchedule[]> {
    return this.everyRow()
      .flatMap((row) => onScheduleFromState(row))
      .filter((schedule) => schedule.projectId === projectId)
      .filter((schedule) => userId === undefined || schedule.userId === userId);
  }

  async findDecided({ take }: { take: number }): Promise<InsightDecidedSchedule[]> {
    return this.everyRow()
      .flatMap((row) => decidedScheduleFromState(row))
      .toSorted(byOnThenId)
      .slice(0, take);
  }

  async findConversation({
    projectId,
    userId,
    boardPointerId,
  }: {
    projectId: string;
    userId: string;
    boardPointerId: string;
  }): Promise<string | null> {
    const schedule = this.everyRow()
      .filter((row) => row.projectId === projectId && row.state.userId === userId)
      .filter((row) => row.state.conversationId !== null)
      .toSorted((a, b) => (a.scheduleId < b.scheduleId ? -1 : 1))
      .find(
        ({ state }) =>
          insightBoardPointerId({ kind: state.boardKind, id: state.boardId }) === boardPointerId,
      );
    return schedule?.state.conversationId ?? null;
  }

  /** Every row with the project and the schedule its key names, beside its run in flight row. */
  private everyRow() {
    return [...this.rows.schedules.entries()].map(([key, row]) => {
      const at = key.lastIndexOf(":");
      return {
        scheduleId: key.slice(at + 1),
        projectId: key.slice(0, at),
        state: row.state,
        started: this.startedOf(key),
      };
    });
  }

  /** The schedule's run in flight row under the same key; `NO_RUN_STARTED` when it has none. */
  private startedOf(key: string): InsightRunInFlightState {
    return this.rows.runsInFlight.get(key)?.state ?? NO_RUN_STARTED;
  }
}
