/**
 * Carries out one daily run: checks the person may have it and the board, briefs Langy, waits,
 * files what is new, renews what it repeats and records how it ended. The outbox may run it
 * twice, so every id, date and write is the run's own and a repeat writes the same.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { ProcessStore } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import {
  INSIGHT_DAILY_RUN_HELD_KEY_MIN_REMAINING_MS,
  INSIGHT_DAILY_RUN_TURN_WAIT_MS,
  type InsightRunBoard,
  type InsightRunFailureReason,
  type InsightRunOutcome,
  type InsightRunQueryCounts,
  type InsightRunReason,
  type InsightScheduleOffReason,
} from "@langwatch/insight-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { LANGY_TRACE_ORIGIN } from "@langwatch/trace-contract";

import type {
  InsightDailyRunExecutor,
  RunBoardIntent,
} from "../eventing/insight-daily-run.intent.ts";
import {
  INSIGHT_DAILY_RUN_PROCESS_NAME,
  insightDailyRunStateSchema,
} from "../eventing/insight-daily-run.process.ts";
import type { InsightRepository } from "../repositories/insight.repository.ts";
import { checkRunAnswer } from "../rules/insight-daily-run-answer.rules.ts";
import { buildDailyRunBrief } from "../rules/insight-daily-run-brief.rules.ts";
import { queriesOfRun, type RecordedQueries } from "../rules/insight-daily-run-reads.rules.ts";
import {
  type DailyRunWindows,
  dailyRunConversationTitle,
  dailyRunWindows,
  insightBoardPointerId,
  matchableInsightsOfBoard,
  openInsightsOfBoard,
  withFiledCount,
} from "../rules/insight-daily-run.rules.ts";
import { turnsScheduleOff } from "../rules/insight-daily-skip-streak.rules.ts";
import type { InsightBoardCheckService } from "./insight-board-check.service.ts";
import type { InsightCommandsService } from "./insight-commands.service.ts";
import type { InsightDailyRunCommandsService } from "./insight-daily-run-commands.service.ts";
import { InsightDailyRunFilingService } from "./insight-daily-run-filing.service.ts";
import { InsightDailyRunInsightsService } from "./insight-daily-run-insights.service.ts";
import type { InsightDailyRunMetricsService } from "./insight-daily-run-metrics.service.ts";
import type { InsightRolloutService } from "./insight-rollout.service.ts";
import type { InsightRunGateService, RunGateResult } from "./insight-run-gate.service.ts";
import type { InsightRunQueryService } from "./insight-run-query.service.ts";

const logger = createLogger("langwatch:insight:daily-run");

/** A run reads calendar days in UTC until a schedule carries the person's own timezone. */
const RUN_TIMEZONE = "UTC";

/**
 * How long before its window a run looks for other runs' conversations: a run that began before
 * the window can still trace into it. Far longer than `INSIGHT_DAILY_RUN_EXPIRY_MS`.
 */
const RUN_CONVERSATIONS_HEADROOM_HOURS = 24;

type RunInput = RunBoardIntent & { projectId: string; isFinalAttempt: boolean };

/** How an attempt ended; what the run filed is counted as its outcome is recorded. */
type RunEnd = Readonly<{
  outcome: InsightRunOutcome;
  reason: InsightRunReason | null;
  /** The insights the run found still true and renewed; they are not counted as filed. */
  renewedCount: number;
  /** How the queries of Langy's turn ended; absent when the run never checked an answer. */
  queries?: InsightRunQueryCounts;
  conversationId: string | null;
  /** The board as the run read it; absent when it never reached the board. */
  board?: InsightRunBoard;
}>;

type ReadyRun = Readonly<{
  gate: Extract<RunGateResult, { ok: true }>;
  board: InsightRunBoard;
  windows: DailyRunWindows;
  /** Whether the project took a trace that is no insight run's; without one Langy is not asked. */
  hasNewTraces: boolean;
  /** The insights this attempt filed so far: the board check's cards, then Langy's findings. */
  filed: Set<string>;
}>;

type StartedTurn = Readonly<{ conversationId: string; turnId: string }>;

type RunOwner = "held" | "handed_on" | "unread";

type SettleInput = Readonly<{
  input: RunInput;
  end: RunEnd;
  /** The insights this attempt filed. */
  filed: ReadonlySet<string>;
  startedAt: number;
}>;

const NOTHING_RENEWED = { renewedCount: 0 } as const;

/** Nothing new to read is no skipped day: the person could have had the run. */
const NO_NEW_TRACES = {
  outcome: "nothing",
  reason: "no_new_traces",
  ...NOTHING_RENEWED,
  conversationId: null,
} as const satisfies RunEnd;

/** Langy's refusals that no retry changes: each ends the run with its own reason. */
const START_REFUSALS: Readonly<Record<string, Pick<RunEnd, "outcome" | "reason">>> = {
  langy_unattended_actor_missing: { outcome: "skipped", reason: "user_missing" },
  langy_unattended_actor_deactivated: { outcome: "skipped", reason: "no_access" },
  langy_unattended_no_langy_access: { outcome: "skipped", reason: "langy_off" },
  langy_insufficient_scope: { outcome: "skipped", reason: "no_access" },
  aggregate_project_is_read_only: { outcome: "skipped", reason: "project_unavailable" },
  project_not_found: { outcome: "skipped", reason: "project_unavailable" },
  // The same run asked a different question: its inputs changed between two attempts.
  langy_idempotency_mismatch: { outcome: "failed", reason: "brief_changed" },
};

/** The code a peer refused with; empty for a failure that is no refusal. */
function codeOf(error: unknown): string {
  return HandledError.isHandled(error) ? error.code : "";
}

function failed(reason: InsightRunFailureReason, conversationId: string | null): RunEnd {
  return { outcome: "failed", reason, ...NOTHING_RENEWED, conversationId };
}

type InsightDailyRunMembers = Readonly<{
  gate: Pick<InsightRunGateService, "check">;
  /** Asked before Langy, and with no model call: what is broken on the board itself. */
  boardCheck: Pick<InsightBoardCheckService, "check">;
  langy: Pick<
    LangyApi,
    | "startUnattendedTurn"
    | "awaitTurnSettlement"
    | "stopTurn"
    | "findRunConversationIds"
    | "findTurnKeyIds"
  >;
  insights: Pick<InsightRepository, "findForReader">;
  /** The one cheap read before Langy is asked: whether the project took any trace. */
  traces: Pick<AnalyticsApi, "findLastOccurredAt">;
  /** The server's record of the queries the turn's Langy keys ran. */
  queryRecord: Pick<AnalyticsApi, "countLangyKeyQueries">;
  queries: Pick<InsightRunQueryService, "keepValid">;
  insightCommands: Pick<InsightCommandsService, "fileInsight" | "renewInsight">;
  runCommands: Pick<
    InsightDailyRunCommandsService,
    "recordRunStarted" | "settleRun" | "turnOffSchedule"
  >;
  metrics: Pick<InsightDailyRunMetricsService, "settled">;
  /** Whether the brief asks for actions and a draft, and whether the run stores them. */
  rollout: Pick<InsightRolloutService, "isActionsEnabled">;
  /**
   * How long a run waits for Langy, from `INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS`; always shorter
   * than the outbox lease, so the run ends first. Absent takes the contract's default.
   */
  turnDeadlineMs?: number;
}>;

export class InsightDailyRunService implements InsightDailyRunExecutor {
  #instances: Pick<ProcessStore, "findByRef"> | undefined;

  readonly #filing: InsightDailyRunFilingService;

  readonly #insights: InsightDailyRunInsightsService;

  private constructor(private readonly members: InsightDailyRunMembers) {
    this.#filing = InsightDailyRunFilingService.create({ commands: members.insightCommands });
    this.#insights = InsightDailyRunInsightsService.create({ insights: members.insights });
  }

  static create(members: InsightDailyRunMembers): InsightDailyRunService {
    return new InsightDailyRunService(members);
  }

  /** The process store of the process that hosts the pipeline, lent when it is built. */
  connect(instances: Pick<ProcessStore, "findByRef">): void {
    this.#instances = instances;
  }

  /**
   * A failure is thrown for the outbox to retry, and the last attempt records it first, so a
   * run never ends without an outcome on its row.
   */
  async run(input: RunInput): Promise<void> {
    const startedAt = nowInstant().epochMilliseconds;
    let filed: ReadonlySet<string> = new Set();
    const settle = (end: RunEnd) => this.settle({ input, end, filed, startedAt });
    let conversationId: string | null = null;
    try {
      await this.settleSuperseded(input);
      const ready = await this.prepare(input);
      if ("outcome" in ready) return await settle(ready);
      filed = ready.filed;
      if (!ready.hasNewTraces) return await settle({ ...NO_NEW_TRACES, board: ready.board });
      const turn = await this.start(input, ready);
      if ("outcome" in turn) return await settle({ ...turn, board: ready.board });
      conversationId = turn.conversationId;
      const end = await this.finish(input, ready, turn);
      await settle({ ...end, board: ready.board });
    } catch (error) {
      if (!input.isFinalAttempt) throw error;
      logger.warn({ error, projectId: input.projectId, runId: input.runId }, "daily run failed");
      const reason = codeOf(error) === "langy_turns_rate_limited" ? "rate_limited" : "error";
      await settle(failed(reason, conversationId));
      throw error;
    }
  }

  private async prepare(input: RunInput): Promise<ReadyRun | RunEnd> {
    const { projectId, userId, slot } = input;
    const gate = await this.members.gate.check({ projectId, userId, board: input.board });
    if (!gate.ok) {
      return { outcome: "skipped", reason: gate.reason, ...NOTHING_RENEWED, conversationId: null };
    }
    // The pointer keeps the board's name as the run found it.
    const board = { ...input.board, name: gate.board.name };
    const windows = dailyRunWindows({ slot, timezone: RUN_TIMEZONE });
    const hasNewTraces = await this.hasNewTraces({ projectId, windows });
    const checkCardIds = await this.members.boardCheck.check({
      run: input,
      gate,
      window: windows.window,
      hasNewTraces,
      // As a run files its findings: handed on or unread, it files nothing.
      mayFile: async () => (await this.ownerOf(input)) === "held",
    });
    return { gate, board, windows, hasNewTraces, filed: new Set(checkCardIds) };
  }

  /**
   * Asked after the gate and before Langy: a project that took no trace costs no model call.
   * The runs' own traces are left out, so a run never makes the next day look busy; a person's
   * chat with Langy counts.
   */
  private async hasNewTraces({
    projectId,
    windows,
  }: {
    projectId: string;
    windows: DailyRunWindows;
  }): Promise<boolean> {
    const since = Temporal.Instant.fromEpochMilliseconds(windows.window.start);
    const newest = await this.members.traces.findLastOccurredAt({
      projectId,
      source: "trace",
      since,
      ...(await this.runTraceExclusion({ projectId, since })),
    });
    return newest.length > 0;
  }

  /** What leaves the runs' own traces out; when they cannot be told apart, all of Langy's go. */
  private async runTraceExclusion({
    projectId,
    since,
  }: {
    projectId: string;
    since: Instant;
  }): Promise<{ excludeConversationIds: string[] } | { excludeOrigins: string[] }> {
    try {
      const excludeConversationIds = await this.members.langy.findRunConversationIds({
        projectId,
        since: since.subtract({ hours: RUN_CONVERSATIONS_HEADROOM_HOURS }),
      });
      return { excludeConversationIds };
    } catch (error) {
      logger.warn({ error, projectId }, "could not tell the runs' own conversations apart");
      return { excludeOrigins: [LANGY_TRACE_ORIGIN] };
    }
  }

  private async start(input: RunInput, ready: ReadyRun): Promise<StartedTurn | RunEnd> {
    const { projectId, userId, scheduleId, runId, slot, since } = input;
    const turn = await this.askLangy(input, ready);
    if ("outcome" in turn) return turn;
    if ((await this.ownerOf(input)) === "handed_on") {
      await this.stop({ projectId, userId, ...turn });
      return failed("timeout", turn.conversationId);
    }
    await this.members.runCommands.recordRunStarted({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      scheduleId,
      userId,
      board: ready.board,
      runId,
      slot,
      since,
      ...turn,
    });
    return turn;
  }

  private async askLangy(input: RunInput, { gate, windows }: ReadyRun) {
    const { projectId, userId, scheduleId, runId, slot, maxInsights, instructions } = input;
    const entries = await this.#insights.findRenewable(input);
    const boardId = insightBoardPointerId(input.board);
    const actionsEnabled = await this.members.rollout.isActionsEnabled({ projectId });
    try {
      return await this.members.langy.startUnattendedTurn({
        projectId,
        userId,
        // The run is the key: a repeat with the same brief is answered with the same turn.
        idempotencyKey: `insight-daily-run:${scheduleId}:${runId}`,
        heldKeyMinRemainingMs: INSIGHT_DAILY_RUN_HELD_KEY_MIN_REMAINING_MS,
        text: buildDailyRunBrief({
          projectId,
          board: gate.board,
          widgets: gate.widgets,
          windows,
          maxInsights,
          openInsights: openInsightsOfBoard({ entries, boardId, slot, actionsEnabled }),
          actionsEnabled,
          instructions: instructions ?? null,
        }),
        title: dailyRunConversationTitle({
          boardName: gate.board.name,
          window: windows.window,
          timezone: RUN_TIMEZONE,
        }),
        // No rate limit on Insights runs for now: what is worth running is not known yet.
        isExemptFromRateLimit: true,
      });
    } catch (error) {
      const refusal = START_REFUSALS[codeOf(error)];
      if (!refusal) throw error;
      return { ...refusal, ...NOTHING_RENEWED, conversationId: null } satisfies RunEnd;
    }
  }

  /**
   * The queries the turn's keys started from the run's start until the turn settled, or until now
   * when Langy holds no settled time; a fault is logged by name only.
   */
  private async recordedQueries({
    projectId,
    from,
    settledAt,
    turn,
  }: {
    projectId: string;
    from: number;
    settledAt: number | undefined;
    turn: StartedTurn;
  }): Promise<RecordedQueries> {
    try {
      const apiKeyIds = await this.members.langy.findTurnKeyIds({ projectId, ...turn });
      const until = settledAt ?? nowInstant().epochMilliseconds;
      const counts = await this.members.queryRecord.countLangyKeyQueries({
        apiKeyIds,
        from,
        until,
      });
      return { kind: "read", counts };
    } catch (error) {
      const fault = error instanceof Error ? error.name : "unknown";
      logger.warn({ projectId, error: fault }, "daily run query record not read");
      return { kind: "unreadable" };
    }
  }

  private async finish(input: RunInput, ready: ReadyRun, turn: StartedTurn): Promise<RunEnd> {
    const { projectId, userId, maxInsights, slot } = input;
    const { conversationId } = turn;
    const wait = await this.members.langy.awaitTurnSettlement({
      projectId,
      userId,
      ...turn,
      signal: AbortSignal.timeout(this.members.turnDeadlineMs ?? INSIGHT_DAILY_RUN_TURN_WAIT_MS),
      // Nobody is there to answer: a question ends the run instead of holding it open.
      shouldSettleOnUserWait: true,
    });
    if (wait.kind !== "settled") {
      await this.stop({ projectId, userId, ...turn });
      return failed(wait.kind === "awaiting_user" ? "needs_input" : "timeout", conversationId);
    }
    const { settlement } = wait;
    if (!settlement.succeeded) return failed("turn_failed", conversationId);
    if (settlement.outcome === "stopped") return failed("turn_stopped", conversationId);

    // Bounded by the turn's own end: a retry read later must not count a later turn's queries.
    const recorded = await this.recordedQueries({
      projectId,
      from: input.since ?? slot,
      settledAt: settlement.endedAt,
      turn,
    });
    const widgets = ready.gate.widgets.map(({ queries, ...widget }) => ({
      ...widget,
      queries: queries.map(({ sql }) => sql),
    }));
    const isQueryStored = widgets.some(({ queries }) => queries.length > 0);
    const answer = checkRunAnswer({
      text: settlement.text,
      parts: settlement.parts,
      queries: queriesOfRun({ recorded, parts: settlement.parts, isQueryStored }),
      maxInsights,
      widgets,
    });
    if (!answer.ok) return failed(answer.reason, conversationId);
    // Asked again: the turn took minutes, and a person who lost access since files nothing.
    const still = await this.members.gate.check({ projectId, userId, board: input.board });
    if (!still.ok) {
      return { outcome: "skipped", reason: still.reason, ...NOTHING_RENEWED, conversationId };
    }
    const findings = await this.members.queries.keepValid({
      projectId,
      userId,
      window: ready.windows.window,
      findings: answer.findings,
    });
    // Asked again: the flag may have turned off while Langy read. Then no action or draft is
    // stored, and a postponement no longer holds an insight open.
    const actionsEnabled = await this.members.rollout.isActionsEnabled({ projectId });
    // Read again: what the person marked done while Langy read is not found again for them.
    const insights = matchableInsightsOfBoard({
      entries: await this.#insights.findRenewable(input),
      boardId: insightBoardPointerId(input.board),
      slot,
      actionsEnabled,
    });
    // Taken over during the turn: its replacement files for the board, and its outcome is not
    // recorded either (settle asks the same). An unread owner files nothing, as one may have.
    const owner = await this.ownerOf(input);
    if (owner === "handed_on") return failed("timeout", conversationId);
    if (owner === "unread") return failed("error", conversationId);
    const source = { conversationId, messageId: settlement.messageId };
    const { window } = ready.windows;
    const run = { ...input, boardName: ready.gate.board.name, window, source, actionsEnabled };
    const onFiled = (insightId: string): void => {
      ready.filed.add(insightId);
    };
    const renewedCount = await this.#filing.write({ run, findings, insights, onFiled });
    // Seen again is not news: a run that filed nothing, as its count tells, found nothing new.
    const queries = answer.queries ? { queries: answer.queries } : {};
    return { outcome: "nothing", reason: null, renewedCount, ...queries, conversationId };
  }

  /**
   * Whether the schedule's process no longer waits on this run: a newer run took it over and
   * records it as lost, or its outcome is on the record. Recording its start or outcome now
   * would name it the newest after a newer run. An unread store is no handover; only filing stops.
   */
  private async ownerOf({ projectId, scheduleId, runId }: RunInput): Promise<RunOwner> {
    // No store lent, or no instance: nothing says the run was handed on.
    if (!this.#instances) return "held";
    let pendingRunId: string | undefined;
    try {
      const instance = await this.#instances.findByRef({
        ref: { processName: INSIGHT_DAILY_RUN_PROCESS_NAME, projectId, processKey: scheduleId },
      });
      if (instance === null) return "held";
      pendingRunId = insightDailyRunStateSchema.parse(instance.state).pendingRun?.runId;
    } catch (error) {
      logger.warn({ error, projectId, scheduleId, runId }, "could not read the run's process");
      return "unread";
    }
    if (pendingRunId === runId) return "held";
    logger.warn({ projectId, scheduleId, runId }, "daily run was handed on; recording nothing");
    return "handed_on";
  }

  /** Best effort: the run's outcome is recorded whether or not the turn could be stopped. */
  private async stop(turn: StartedTurn & { projectId: string; userId: string }): Promise<void> {
    try {
      await this.members.langy.stopTurn(turn);
    } catch (error) {
      logger.warn({ error, ...turn }, "could not stop a daily run's turn");
    }
  }

  /**
   * The run this one replaces is recorded as lost first, with its own start. A repeat once the
   * process folded this run's outcome is skipped; one before is an older run's, which the run in
   * flight row drops. Rare trade: a takeover after the run's expiry leaves it unrecorded.
   */
  private async settleSuperseded(input: RunInput): Promise<void> {
    const { projectId, scheduleId, userId, board, supersedes } = input;
    if (!supersedes || (await this.ownerOf(input)) === "handed_on") return;
    const { runId } = supersedes;
    const filed = await this.#insights.countFiled({ ...input, runId, filed: new Set() });
    await this.members.runCommands.settleRun({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      scheduleId,
      userId,
      board,
      ...supersedes,
      ...withFiledCount({ end: failed("timeout", null), filed }),
      idLayout: "v2",
    });
    this.members.metrics.settled({ outcome: "failed", reason: "timeout" });
  }

  /**
   * Records how the run ended, and turns its schedule off when that end leaves it nothing to
   * run for. A run the outbox carries out twice is counted twice; its outcome is recorded once.
   */
  private async settle({ input, end, filed, startedAt }: SettleInput): Promise<void> {
    const { projectId, scheduleId, userId, runId, slot, since, skippedDaysBefore } = input;
    const { board = input.board, ...ended } = end;
    const result = withFiledCount({
      end: ended,
      filed: await this.#insights.countFiled({ ...input, filed }),
    });
    // Asked after the count: a run replaced during that read must not turn its schedule off.
    if ((await this.ownerOf(input)) === "handed_on") return;
    const envelope = { tenantId: projectId, scheduleId, userId, board };
    const settledAt = nowInstant().epochMilliseconds;
    await this.members.runCommands.settleRun({
      ...envelope,
      occurredAt: settledAt,
      runId,
      slot,
      since,
      ...result,
      // A run's outcome is stored once (its command is keyed by the run), so the first one is new.
      idLayout: "v2",
    });
    const { outcome, reason } = result;
    this.members.metrics.settled({ outcome, reason, durationMs: settledAt - startedAt });
    if (!turnsScheduleOff({ end: result, skippedDaysBefore })) return;
    const offReason: InsightScheduleOffReason =
      reason === "board_deleted" ? "board_deleted" : "skipped_days";
    await this.members.runCommands.turnOffSchedule({
      ...envelope,
      occurredAt: nowInstant().epochMilliseconds,
      by: "system",
      reason: offReason,
    });
  }
}
