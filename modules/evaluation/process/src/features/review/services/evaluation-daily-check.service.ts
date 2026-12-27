/**
 * An online evaluation's checks of one UTC day: a stronger model where it is switched on, then the
 * thumbs down the project's users gave (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
import { internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationDailyCheckRepository } from "../../../repositories/evaluation-daily-check.repository.ts";
import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import { storedVerdictsOf } from "../../../rules/evaluation-backtest.rules.ts";
import {
  DAILY_CHECK_KEPT_MS,
  isCheckedDaily,
  isDailyCheckDue,
  THUMBS_CHECK_MAX_TRACES,
  THUMBS_CHECK_WINDOW_MS,
  thumbsTallyOf,
} from "../../../rules/evaluation-daily-check.rules.ts";
import { spendDayOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationRejudgeService } from "./evaluation-rejudge.service.ts";

const logger = createLogger("langwatch:evaluation:daily-check");

const MONITORS_PER_PAGE = 500;
/** Enough for every evaluation there is; a clock that never ends would hold its outbox row. */
const PAGES_PER_TICK = 400;
const TRACES_PER_READ = 100;

/** One evaluation whose checks of the day are due. */
export type DueDailyCheck = Readonly<{ projectId: string; monitorId: string; day: string }>;

type EvaluationDailyCheckDeps = Readonly<{
  checks: Pick<
    EvaluationDailyCheckRepository,
    "findCheckedMonitorIds" | "saveCheck" | "deleteBefore"
  >;
  monitors: Pick<MonitorApi, "listOnMessageMonitors" | "findById">;
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  rejudge: Pick<EvaluationRejudgeService, "run">;
  traces: Pick<TraceApi, "findThumbsDownTraceIds">;
  runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
  /** The project's own proof for reading its results. */
  authz: Pick<AuthzApi, "authorizeInternal">;
  now?: () => number;
}>;

export class EvaluationDailyCheckService {
  static create(deps: EvaluationDailyCheckDeps): EvaluationDailyCheckService {
    return new EvaluationDailyCheckService(deps);
  }

  private constructor(private readonly deps: EvaluationDailyCheckDeps) {}

  /** The evaluations whose hour came and that have no thumbs check yet; old checks go first. */
  async findDue({ nowMs }: { nowMs: number }): Promise<DueDailyCheck[]> {
    await this.deps.checks.deleteBefore({ beforeMs: nowMs - DAILY_CHECK_KEPT_MS });
    const { day } = spendDayOf(nowMs);
    const flags = new Map<string, Promise<boolean>>();
    const isOn = (projectId: string) => {
      const known = flags.get(projectId) ?? this.deps.flag.isOn(projectId);
      flags.set(projectId, known);
      return known;
    };
    const due: DueDailyCheck[] = [];
    let afterId: string | undefined;
    for (let pages = 0; pages < PAGES_PER_TICK; pages += 1) {
      const page = await this.deps.monitors.listOnMessageMonitors({
        ...(afterId === undefined ? {} : { afterId }),
        limit: MONITORS_PER_PAGE,
      });
      const reached = page.filter(({ id }) => isDailyCheckDue({ monitorId: id, nowMs }));
      const checked = await this.deps.checks.findCheckedMonitorIds({
        monitorIds: reached.map(({ id }) => id),
        kind: "thumbs",
        day,
      });
      const done = new Set(checked);
      for (const { id: monitorId, projectId } of reached) {
        if (!done.has(monitorId) && (await isOn(projectId)))
          due.push({ projectId, monitorId, day });
      }
      if (page.length < MONITORS_PER_PAGE) break;
      afterId = page.at(-1)?.id;
    }
    return due;
  }

  /**
   * The thumbs check goes last: its row ends the day, also after judging again failed. A stopped
   * worker or a failed thumbs check leaves the day open, and the next hour's clock sends it again.
   */
  async run({ projectId, monitorId, day }: DueDailyCheck): Promise<void> {
    const done = await this.deps.checks.findCheckedMonitorIds({
      monitorIds: [monitorId],
      kind: "thumbs",
      day,
    });
    if (done.length > 0) return;
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor || !isCheckedDaily(monitor)) return;
    if (!(await this.deps.flag.isOn(projectId))) return;
    try {
      await this.deps.rejudge.run({ monitor, day });
    } catch (error) {
      logger.warn({ projectId, monitorId, day, error }, "Results could not be judged again today");
    }
    try {
      await this.checkThumbs({ monitor, day });
    } catch (error) {
      logger.warn(
        { projectId, monitorId, day, error },
        "The day's thumbs could not be read; they are checked again within the hour",
      );
    }
  }

  private async checkThumbs({
    monitor,
    day,
  }: {
    monitor: MonitorWithEvaluator;
    day: string;
  }): Promise<void> {
    const { projectId, id: monitorId, evaluator } = monitor;
    const nowMs = this.now();
    const traceIds = await this.deps.traces.findThumbsDownTraceIds({
      projectId,
      from: nowMs - THUMBS_CHECK_WINDOW_MS,
      to: nowMs,
      limit: THUMBS_CHECK_MAX_TRACES,
    });
    const verdicts = await this.verdictsOf({ monitor, traceIds });
    await this.deps.checks.saveCheck({
      projectId,
      monitorId,
      kind: "thumbs",
      day,
      evaluatorVersion: evaluator?.version ?? null,
      ...thumbsTallyOf(verdicts),
      note: null,
      createdAtMs: nowMs,
    });
  }

  /** The running version's latest verdict on each trace it judged. */
  private async verdictsOf({
    monitor,
    traceIds,
  }: {
    monitor: MonitorWithEvaluator;
    traceIds: readonly string[];
  }) {
    if (traceIds.length === 0) return [];
    const { projectId, id: monitorId, evaluator, evaluatorSince } = monitor;
    const authorization = await this.deps.authz.authorizeInternal({
      actor: internalActor("evaluation.daily-check"),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationDailyCheckService.run" },
    });
    const verdicts = [];
    for (let start = 0; start < traceIds.length; start += TRACES_PER_READ) {
      const runs = await this.deps.runs.findTraceEvaluations({
        authorization,
        traceIds: traceIds.slice(start, start + TRACES_PER_READ),
        withoutInputs: true,
      });
      const stored = storedVerdictsOf({
        runs,
        monitorId,
        version: evaluator?.version ?? null,
        since: Math.max(evaluator?.createdAt.getTime() ?? 0, evaluatorSince?.getTime() ?? 0),
      });
      verdicts.push(...stored.values());
    }
    return verdicts;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
