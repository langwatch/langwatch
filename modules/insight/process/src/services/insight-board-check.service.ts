/**
 * Looks at a board before Langy is asked, with no model call: runs each widget's stored queries
 * as the run's person, asks whether any trace arrived, and files a card for each problem.
 * Nothing it meets fails the run: a check that cannot be made is logged and files nothing.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import { validateDashboardWidgetQueryParams } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { HandledError } from "@langwatch/handled-error";
import type { InsightEntry, InsightRunBoard } from "@langwatch/insight-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import type { InsightRepository } from "../repositories/insight.repository.ts";
import {
  type BoardCheckCard,
  boardCheckCards,
  type BrokenWidget,
  INSIGHT_BOARD_CHECK_MAX_MS,
  isEmptyResult,
  missingAttributeFault,
  openBoardCheckKeys,
  readQueryFailure,
  UNSEEN_ATTRIBUTE_DAYS,
  type WidgetFault,
} from "../rules/insight-board-check.rules.ts";
import {
  boardCheckInsightId,
  DAILY_RUN_GRANULARITY_SECONDS,
  type DailyRunWindows,
  insightBoardPointerId,
  runFindingPointer,
} from "../rules/insight-daily-run.rules.ts";
import type { InsightCommandsService } from "./insight-commands.service.ts";
import type { InsightRolloutService } from "./insight-rollout.service.ts";
import type { RunGateResult, RunWidgetQuery } from "./insight-run-gate.service.ts";

const logger = createLogger("langwatch:insight:board-check");

/** As many of the person's newest insights as a run reads. */
const OPEN_INSIGHTS_READ_LIMIT = 500;

type CheckAnalytics = Pick<
  AnalyticsApi,
  | "findLastOccurredAt"
  | "resolveRunCaller"
  | "executeLangWatchQL"
  | "mightJudgeLangWatchQL"
  | "findLangWatchQLUnseenAttributes"
>;

type InsightBoardCheckMembers = Readonly<{
  analytics: CheckAnalytics;
  insights: Pick<InsightRepository, "findForReader">;
  commands: Pick<InsightCommandsService, "fileInsight">;
  rollout: Pick<InsightRolloutService, "isActionsEnabled">;
  /** How long the check may read; absent takes `INSIGHT_BOARD_CHECK_MAX_MS`. */
  deadlineMs?: number;
}>;

export type BoardCheckInput = Readonly<{
  run: Readonly<{
    projectId: string;
    userId: string;
    scheduleId: string;
    runId: string;
    slot: number;
    board: InsightRunBoard;
  }>;
  gate: Extract<RunGateResult, { ok: true }>;
  window: DailyRunWindows["window"];
  /** Whether a trace other than the insight runs' own arrived: then there was traffic. */
  hasNewTraces: boolean;
  /** Whether the run is still its schedule's; asked once, before the first card is filed. */
  mayFile: () => Promise<boolean>;
}>;

type Deadline = Readonly<{ signal: AbortSignal; within: <T>(work: Promise<T>) => Promise<T> }>;

/** `unproven`: the query was not run, or failed for a reason that is not its own. */
type QueryVerdict = "answered" | "empty" | "unproven" | "stop" | WidgetFault;

type WidgetVerdict = "fine" | "stop" | WidgetFault;

type WidgetRun = Readonly<{
  input: BoardCheckInput;
  caller: LangWatchQLRunCaller;
  deadline: Deadline;
  widgetId: string;
  queries: readonly RunWidgetQuery[];
}>;

type QueryRun = Omit<WidgetRun, "queries"> & Readonly<{ query: RunWidgetQuery }>;

/** A wait that ends at the deadline even when the work it waits for ignores the signal. */
function deadlineIn(ms: number): Deadline {
  const signal = AbortSignal.timeout(ms);
  const expired = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("The board check ran out of time")), {
      once: true,
    });
  });
  // Nothing may be waiting when the time runs out.
  expired.catch(() => undefined);
  return { signal, within: (work) => Promise.race([work, expired]) };
}

/** Whether any query names a project other than the run's; an empty list, never stored, does. */
function namesAnotherProject({
  queries,
  projectId,
}: {
  queries: readonly RunWidgetQuery[];
  projectId: string;
}): boolean {
  return queries.some(
    ({ projects }) => projects?.length === 0 || projects?.some((id) => id !== projectId),
  );
}

/** Whether the check runs a query on default values, which the widget's code may never pass. */
function runsOnDefaults({ parameters }: RunWidgetQuery): boolean {
  return parameters !== undefined && parameters.length > 0;
}

/** What the failure proves is wrong with the widget's own query, or `unproven`. */
function provenFault({
  error,
  query,
  readsOwnProjectOnly,
}: {
  error: unknown;
  query: RunWidgetQuery;
  readsOwnProjectOnly: boolean;
}): WidgetFault | "unproven" {
  const failure = readQueryFailure(error);
  if (!failure.isBroken) return "unproven";
  // It ran in the run's project: of a board that reads elsewhere only the text is proof.
  const holdsForBoard = readsOwnProjectOnly || failure.isFromStatementAlone;
  const isDefaultsDoing = failure.mayBeFromValue && runsOnDefaults(query);
  return holdsForBoard && !isDefaultsDoing ? failure.fault : "unproven";
}

export class InsightBoardCheckService {
  private constructor(private readonly members: InsightBoardCheckMembers) {}

  static create(members: InsightBoardCheckMembers): InsightBoardCheckService {
    return new InsightBoardCheckService(members);
  }

  /** Files what is wrong with the board, and answers how many cards this run filed for it. */
  async check(input: BoardCheckInput): Promise<number> {
    const { projectId, runId } = input.run;
    try {
      return await this.#check(input);
    } catch (error) {
      logger.warn({ error, projectId, runId }, "could not check a daily run's board");
      return 0;
    }
  }

  async #check(input: BoardCheckInput): Promise<number> {
    const { run, window } = input;
    const { projectId, userId, slot } = run;
    const { insights, rollout, deadlineMs } = this.members;
    const deadline = deadlineIn(deadlineMs ?? INSIGHT_BOARD_CHECK_MAX_MS);
    const entries = await deadline.within(
      insights.findForReader({ projectId, userId, limit: OPEN_INSIGHTS_READ_LIMIT }),
    );
    const actionsEnabled = await deadline.within(rollout.isActionsEnabled({ projectId }));
    const filedBefore = this.#filedBefore({ input, entries });
    const isQuiet = await this.#isQuiet({ input, deadline });
    const cards = boardCheckCards({
      broken: await this.#brokenWidgets({ input, deadline }),
      quietSince: isQuiet ? window.start : null,
      openKeys: openBoardCheckKeys({
        entries,
        filedBefore,
        boardId: insightBoardPointerId(run.board),
        slot,
        actionsEnabled,
      }),
      kind: run.board.kind,
    });
    const filed = await this.#file({ input, cards });
    // The run's count holds what its earlier attempts filed, each card once.
    return new Set([...filedBefore.map(({ id }) => id), ...filed]).size;
  }

  /** The cards an earlier attempt of the same run filed. */
  #filedBefore({
    input: { run },
    entries,
  }: {
    input: BoardCheckInput;
    entries: readonly InsightEntry[];
  }): InsightEntry[] {
    return entries.filter(
      ({ id, findingKey }) =>
        findingKey !== null && id === boardCheckInsightId({ ...run, key: findingKey }),
    );
  }

  /** Whether a project that sent traces before sent none in the window, the runs' own included. */
  async #isQuiet({
    input,
    deadline,
  }: {
    input: BoardCheckInput;
    deadline: Deadline;
  }): Promise<boolean> {
    const { run, gate, window, hasNewTraces } = input;
    // The project's silence says nothing of a board that reads elsewhere.
    if (hasNewTraces || !gate.hasReceivedTraces || !gate.readsOwnProjectOnly) return false;
    const { projectId, runId } = run;
    if (gate.widgets.some(({ queries }) => namesAnotherProject({ queries, projectId }))) {
      return false;
    }
    try {
      const newest = await deadline.within(
        this.members.analytics.findLastOccurredAt({
          projectId,
          source: "trace",
          since: Temporal.Instant.fromEpochMilliseconds(window.start),
        }),
      );
      return newest.length === 0;
    } catch (error) {
      logger.warn({ error, projectId, runId }, "could not ask whether a project has traffic");
      return false;
    }
  }

  /**
   * One query at a time, on the check's own per-minute limit, so Langy and the members keep
   * theirs. It stops at the first refusal for it and keeps what it found.
   */
  async #brokenWidgets({
    input,
    deadline,
  }: {
    input: BoardCheckInput;
    deadline: Deadline;
  }): Promise<BrokenWidget[]> {
    const { projectId, userId, runId } = input.run;
    const broken: BrokenWidget[] = [];
    let caller: LangWatchQLRunCaller;
    try {
      caller = await deadline.within(
        this.members.analytics.resolveRunCaller({ projectId, userId }),
      );
    } catch (error) {
      logger.warn({ error, projectId, runId }, "could not run a board's widgets");
      return broken;
    }
    for (const { id, name, queries } of input.gate.widgets) {
      const verdict = await this.#widgetVerdict({ input, caller, deadline, widgetId: id, queries });
      if (verdict === "stop") break;
      if (verdict !== "fine") broken.push({ id, name, fault: verdict });
    }
    return broken;
  }

  /**
   * The widget's first broken query decides; the rest of its queries are not run. One whose every
   * query ran and came back empty is asked about further, and only where there was traffic.
   */
  async #widgetVerdict({ queries, ...run }: WidgetRun): Promise<WidgetVerdict> {
    let isEmpty = queries.length > 0;
    for (const query of queries) {
      const verdict = await this.#queryVerdict({ ...run, query });
      if (verdict === "stop" || typeof verdict === "object") return verdict;
      isEmpty &&= verdict === "empty";
    }
    if (!isEmpty || !run.input.hasNewTraces) return "fine";
    return this.#emptyWidgetVerdict({ ...run, queries });
  }

  /** An empty widget is no problem by itself: only an attribute no trace has makes it one. */
  async #emptyWidgetVerdict({
    input: { run, gate, window },
    deadline,
    widgetId,
    queries,
  }: WidgetRun): Promise<WidgetVerdict> {
    const { projectId, runId } = run;
    // The project's own traces say nothing of what another project sends.
    if (!gate.readsOwnProjectOnly) return "fine";
    if (namesAnotherProject({ queries, projectId })) return "fine";
    const since = Temporal.Instant.fromEpochMilliseconds(window.end).subtract({
      hours: UNSEEN_ATTRIBUTE_DAYS * 24,
    });
    const unseen = new Set<string>();
    try {
      for (const query of queries) {
        const { sql } = query;
        const keys = await deadline.within(
          this.members.analytics.findLangWatchQLUnseenAttributes({ projectId, sql, since }),
        );
        // Only its default may have emptied it: with another value it may show data.
        if (keys.length === 0 && runsOnDefaults(query)) return "fine";
        for (const key of keys) unseen.add(key);
      }
    } catch (error) {
      logger.warn({ error, projectId, runId, widgetId }, "could not check a widget's attributes");
      return deadline.signal.aborted ? "stop" : "fine";
    }
    return unseen.size > 0 ? missingAttributeFault({ keys: [...unseen] }) : "fine";
  }

  async #queryVerdict({
    input,
    caller,
    deadline,
    widgetId,
    query,
  }: QueryRun): Promise<QueryVerdict> {
    const { run, gate, window } = input;
    const { analytics } = this.members;
    // A judged query calls a paid model, and one with no default is the widget's own to fill.
    const defaults = validateDashboardWidgetQueryParams({ query, params: {} });
    if (!defaults.ok || analytics.mightJudgeLangWatchQL({ sql: query.sql })) {
      return "unproven";
    }
    try {
      const result = await deadline.within(
        analytics.executeLangWatchQL({
          ...caller,
          sql: query.sql,
          parameters: defaults.params,
          timeWindow: {
            start: Temporal.Instant.fromEpochMilliseconds(window.start).toString(),
            end: Temporal.Instant.fromEpochMilliseconds(window.end).toString(),
          },
          granularitySeconds: DAILY_RUN_GRANULARITY_SECONDS,
          sources: query.sources ?? null,
          ...(query.projects ? { projects: query.projects } : {}),
          userId: run.userId,
          rateBudget: "insight_board_check",
          signal: deadline.signal,
          telemetry: {
            caller: "insight_run",
            dashboardId: insightBoardPointerId(run.board),
            widgetId,
          },
        }),
      );
      return isEmptyResult(result) ? "empty" : "answered";
    } catch (error) {
      const fault = provenFault({ error, query, readsOwnProjectOnly: gate.readsOwnProjectOnly });
      if (fault !== "unproven") return fault;
      const { projectId, runId } = run;
      logger.warn({ error, projectId, runId, widgetId }, "could not check a widget's query");
      const isLimited = HandledError.isHandled(error) && error.code === "lwql_rate_limited";
      return isLimited || deadline.signal.aborted ? "stop" : "unproven";
    }
  }

  /** Files each card under the run's own ids and slot, so a repeat files the same; its ids. */
  async #file({
    input,
    cards,
  }: {
    input: BoardCheckInput;
    cards: readonly BoardCheckCard[];
  }): Promise<string[]> {
    if (cards.length === 0 || !(await input.mayFile())) return [];
    const { projectId, runId } = input.run;
    const filed: string[] = [];
    for (const card of cards) {
      try {
        filed.push(await this.#fileCard({ input, card }));
      } catch (error) {
        logger.warn({ error, projectId, runId, key: card.key }, "could not file a board's card");
      }
    }
    return filed;
  }

  async #fileCard({
    input: { run, gate },
    card,
  }: {
    input: BoardCheckInput;
    card: BoardCheckCard;
  }): Promise<string> {
    const { key, widget, ...words } = card;
    const insightId = boardCheckInsightId({ ...run, key });
    await this.members.commands.fileInsight({
      tenantId: run.projectId,
      occurredAt: run.slot,
      insightId,
      ...words,
      topic: null,
      findingKey: key,
      lwql: null,
      replay: null,
      // No Langy answer stands behind the card, so there is none to open.
      source: null,
      actions: [],
      draft: null,
      board: runFindingPointer({ board: run.board, name: gate.board.name, widget }),
      filedVia: "run",
      // The schedule is one person's, so its cards are theirs (ADR-006, decisions 2 and 11).
      audience: "person",
      ownerUserId: run.userId,
      filedByUserId: null,
      // Filed before any Langy turn, so no turn has a source to stamp (ADR-006, decision 15).
      turnSource: null,
    });
    return insightId;
  }
}
