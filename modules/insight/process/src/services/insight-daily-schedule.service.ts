import { curatedBoardDefinitionById } from "@langwatch/analytics-catalogue";
import { type DashboardApi, DashboardNotFoundError } from "@langwatch/dashboard-contract";
import { ValidationError } from "@langwatch/handled-error";
import {
  type ConfigureInsightDailyRunInput,
  configureInsightDailyRunInputSchema,
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  type InsightBoardDailyRun,
  type InsightBoardDailyRunScope,
  type InsightDailyRun,
  type InsightDailyRunRequested,
  type InsightDailyRunSetting,
  type InsightRunBoard,
  type RequestInsightDailyRunInput,
  requestInsightDailyRunInputSchema,
  type TurnOffInsightDailyRunInput,
  turnOffInsightDailyRunInputSchema,
} from "@langwatch/insight-contract";
import { generate, KSUID_RESOURCES } from "@langwatch/ksuid";
import { nowInstant } from "@langwatch/time";

import type { InsightDailyScheduleRepository } from "../repositories/insight-daily-schedule.repository.ts";
import { dailyScheduleId, pointerName } from "../rules/insight-daily-run.rules.ts";
import { UNDECIDED_DAILY_RUN_SETTING } from "../rules/insight-daily-schedule-row.rules.ts";
import type { InsightDailyRunCommandsService } from "./insight-daily-run-commands.service.ts";

type Reader = { userId: string };

/** The writing notes a requested run carries; none when absent or null. */
type RunNotes = { instructions?: string | null };

const DAILY_RUN_NOT_ON = "Turn this board's daily insights on before running them now.";

type InsightDailyScheduleMembers = Readonly<{
  schedules: InsightDailyScheduleRepository;
  commands: InsightDailyRunCommandsService;
  dashboards: Pick<DashboardApi, "getBoard">;
}>;

/**
 * A person's daily runs: their setting on a board, asking for one run, and reading how each
 * board's last run ended. Every write only records an event; the worker arms the wake, and
 * whether the person may have a run is decided each time one starts.
 */
export class InsightDailyScheduleService {
  private constructor(private readonly members: InsightDailyScheduleMembers) {}

  static create(members: InsightDailyScheduleMembers): InsightDailyScheduleService {
    return new InsightDailyScheduleService(members);
  }

  /**
   * Records the request and answers its id and time. The id names no run: the schedule's process
   * starts one for it only when none is in flight for the board, and the worker decides that later.
   * The request carries the notes its run writes with; an operator's carries none.
   */
  async requestRun({
    instructions,
    ...input
  }: RequestInsightDailyRunInput & RunNotes): Promise<InsightDailyRunRequested> {
    const { projectId, userId, board, maxInsights } =
      requestInsightDailyRunInputSchema.parse(input);
    const requestId = generate(KSUID_RESOURCES.INSIGHT_RUN).toString();
    const requestedAt = nowInstant().epochMilliseconds;
    await this.members.commands.requestRun({
      tenantId: projectId,
      occurredAt: requestedAt,
      scheduleId: dailyScheduleId({ projectId, userId, board }),
      userId,
      board,
      requestId,
      maxInsights,
      ...(instructions ? { instructions } : {}),
    });
    return { requestId, requestedAt };
  }

  /**
   * Run now, as the person asks it: refused unless their run on the board is on. A run already
   * in flight answers its own id and requests nothing; the caller follows it. The run asks for
   * the schedule's own maximum and notes. An operator's run is asked through {@link requestRun}.
   */
  async runNow(input: RequestInsightDailyRunInput): Promise<InsightDailyRunRequested> {
    const { state, runInFlight, settings } = await this.getSetting(input);
    // The presentation reads `formErrors`, so the caller is told what to do, not only the code.
    if (state !== "on") {
      throw new ValidationError(DAILY_RUN_NOT_ON, { meta: { formErrors: [DAILY_RUN_NOT_ON] } });
    }
    if (runInFlight !== null) {
      return { requestId: runInFlight.runId, requestedAt: nowInstant().epochMilliseconds };
    }
    // A board that is on always has settings; the caller's maximum stands in only without them.
    return this.requestRun({
      ...input,
      maxInsights: settings?.maxInsights ?? input.maxInsights,
      instructions: settings?.instructions,
    });
  }

  findForUser(input: { projectId: string; userId: string }): Promise<InsightDailyRun[]> {
    return this.members.schedules.findForUser(input);
  }

  /** The person's own setting on the board; a board they never decided on reads `undecided`. */
  getSetting({
    projectId,
    userId,
    board,
  }: InsightBoardDailyRunScope & Reader): Promise<InsightDailyRunSetting> {
    const scheduleId = dailyScheduleId({ projectId, userId, board });
    return this.settingOf({ projectId, userId, scheduleId });
  }

  /** Each board the person has a daily run on, its setting read as {@link getSetting} reads it. */
  async findSettingsForUser(input: {
    projectId: string;
    userId: string;
  }): Promise<InsightBoardDailyRun[]> {
    const runs = await this.members.schedules.findForUser(input);
    return Promise.all(
      runs.map(async ({ id, board }) => ({
        board,
        setting: await this.settingOf({ ...input, scheduleId: id }),
      })),
    );
  }

  /**
   * A run that started longer ago than a run may take is lost: it is no run in flight, and it
   * is named as lost until the next run records it.
   */
  private async settingOf({
    projectId,
    userId,
    scheduleId,
  }: {
    projectId: string;
    userId: string;
    scheduleId: string;
  }): Promise<InsightDailyRunSetting> {
    const [setting = UNDECIDED_DAILY_RUN_SETTING] = await this.members.schedules.findSetting({
      projectId,
      userId,
      scheduleId,
    });
    const { runInFlight } = setting;
    const isLost =
      runInFlight !== null &&
      nowInstant().epochMilliseconds - runInFlight.startedAt >= INSIGHT_DAILY_RUN_EXPIRY_MS;
    if (!isLost) return setting;
    const { runId, startedAt } = runInFlight;
    return { ...setting, runInFlight: null, lostRun: { runId, startedAt } };
  }

  /**
   * Turns the person's run on for a board they can open now, or changes it. Whether they can
   * still open it later is asked again by every run.
   */
  async configure({ userId, ...input }: ConfigureInsightDailyRunInput & Reader): Promise<void> {
    const { projectId, board, ...settings } = configureInsightDailyRunInputSchema.parse(input);
    const opened = await this.openBoard({ projectId, userId, board });
    await this.members.commands.configureSchedule({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      scheduleId: dailyScheduleId({ projectId, userId, board }),
      userId,
      board: opened,
      ...settings,
    });
  }

  /** Off needs no board: a person turns off the run of a board that is gone, too. */
  async turnOff({ userId, ...input }: TurnOffInsightDailyRunInput & Reader): Promise<void> {
    const { projectId, board } = turnOffInsightDailyRunInputSchema.parse(input);
    await this.members.commands.turnOffSchedule({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      scheduleId: dailyScheduleId({ projectId, userId, board }),
      userId,
      board,
      by: "person",
      reason: null,
    });
  }

  /**
   * The pointer a schedule keeps. A stored board is read as the person, so the dashboard
   * module refuses one they cannot open as not found, and its name is the board's own. A From
   * LangWatch board is read from the catalogue: one no longer offered is not found, too.
   */
  private async openBoard({
    projectId,
    userId,
    board,
  }: {
    projectId: string;
    userId: string;
    board: InsightRunBoard;
  }): Promise<InsightRunBoard> {
    if (board.kind === "template") {
      const curated = curatedBoardDefinitionById(board.id);
      if (!curated) throw new DashboardNotFoundError({ projectId });
      return { ...board, name: pointerName({ name: curated.name, fallback: board.id }) };
    }
    const stored = await this.members.dashboards.getBoard({
      projectId,
      dashboardId: board.id,
      viewer: { userId },
    });
    return { ...board, name: pointerName({ name: stored.name, fallback: board.id }) };
  }
}
