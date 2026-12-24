import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi, TraceCandidate } from "@langwatch/trace-contract";

import type {
  BackfillCounts,
  BackfillCursor,
  BackfillKey,
  BackfillRecord,
  EvaluationBackfillRepository,
} from "../../../repositories/evaluation-backfill.repository.ts";
import {
  afterBackfillDay,
  BACKFILL_PAGE_PAUSE_MS,
  BACKFILL_PAGES_PER_RUN,
  type BackfillStep,
  backfillStepOf,
  type BackfillTarget,
  backfillEligibilityOf,
  backfillEvaluationId,
  findBackfillDay,
} from "../../../rules/evaluation-backfill.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type {
  BackfillMatch,
  BackfillReads,
  EvaluationBackfillPageService,
} from "./evaluation-backfill-page.service.ts";

const logger = createLogger("langwatch:evaluation:backfill-run");

const NOTHING_READ: BackfillCounts = { checked: 0, matched: 0, alreadyJudged: 0, sent: 0 };

type BackfillEnd = Omit<Extract<BackfillStep, { kind: "end" }>, "kind">;

type EvaluationBackfillRunDeps = Readonly<{
  backfills: Pick<EvaluationBackfillRepository, "find" | "advance" | "end">;
  flag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "findById">;
  traces: Pick<TraceApi, "listTraceCandidates">;
  pages: Pick<EvaluationBackfillPageService, "openReads" | "check" | "matchesOf">;
  /** Sends executeEvaluation for one trace, under the backfill's job id. */
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}>;

/**
 * One minute of a running backfill: pages of stored traces, newest first, checked against the
 * query and sent to the judge, its place saved after each page. ADR-277.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
export class EvaluationBackfillRunService {
  static create(deps: EvaluationBackfillRunDeps): EvaluationBackfillRunService {
    return new EvaluationBackfillRunService(deps);
  }

  private readonly workerSinceMs: number;

  private constructor(private readonly deps: EvaluationBackfillRunDeps) {
    this.workerSinceMs = this.now();
  }

  /** A failure keeps the backfill's place: the next minute reads the same page again. */
  async run(key: BackfillKey): Promise<void> {
    const reads = this.deps.pages.openReads({ projectId: key.projectId, budget: "backfill" });
    try {
      for (let page = 0; page < BACKFILL_PAGES_PER_RUN; page += 1) {
        if (page > 0) await this.wait(BACKFILL_PAGE_PAUSE_MS);
        if (!(await this.runPage({ key, reads }))) return;
      }
    } catch (error) {
      logger.warn(
        { ...key, error: error instanceof Error ? error.message : String(error) },
        "A backfill could not go on; it runs again from its place in a minute",
      );
    }
  }

  /** Reads one page, or ends the backfill; false when this run has nothing more to do. */
  private async runPage({
    key,
    reads,
  }: {
    key: BackfillKey;
    reads: BackfillReads;
  }): Promise<boolean> {
    const [row] = await this.deps.backfills.find(key);
    if (row?.status !== "running") return false;
    const state = await this.targetOf(row);
    if (state.kind === "gone") return this.end({ key, end: state });
    const step = backfillStepOf({
      row,
      workerSinceMs: this.workerSinceMs,
      nowMs: this.now(),
    });
    if (step.kind === "end") return this.end({ key, end: step });
    if (step.kind === "wait") return false;
    await this.readPage({ row, target: state.target, limit: step.limit, reads });
    return true;
  }

  private async end({ key, end }: { key: BackfillKey; end: BackfillEnd }): Promise<false> {
    const { status, reason } = end;
    await this.deps.backfills.end({ ...key, status, reason, nowMs: this.now() });
    logger.info({ ...key, status, reason }, "A backfill ended");
    return false;
  }

  /** The evaluation the backfill was confirmed for, or why it is no longer that one. */
  private async targetOf(
    row: BackfillRecord,
  ): Promise<
    Readonly<{ kind: "same"; target: BackfillTarget }> | (Readonly<{ kind: "gone" }> & BackfillEnd)
  > {
    const gone = (reason: BackfillEnd["reason"]) =>
      ({ kind: "gone", status: "stopped", reason }) as const;
    const monitor = await this.deps.monitors.findById({
      projectId: row.projectId,
      id: row.monitorId,
    });
    if (!monitor) return gone("removed");
    if (!monitor.enabled) return gone("off");
    if (!(await this.deps.flag.isOnStrictly(row.projectId))) return gone("not_enabled");
    const isSame =
      monitor.updatedAt.getTime() === row.monitorRevisionMs &&
      (monitor.evaluator?.version ?? null) === row.evaluatorVersion;
    const eligibility = backfillEligibilityOf(monitor);
    if (!isSame || eligibility.kind === "refused") return gone("changed");
    return { kind: "same", target: eligibility.target };
  }

  private async readPage({
    row,
    target,
    limit,
    reads,
  }: {
    row: BackfillRecord;
    target: BackfillTarget;
    limit: number;
    reads: BackfillReads;
  }): Promise<void> {
    const key = { projectId: row.projectId, id: row.id };
    const range = { from: row.fromMs, to: row.toMs };
    const { traces, cursor } = await this.nextTraces({ row, range, limit });
    let page = NOTHING_READ;
    if (traces.length > 0) {
      const checked = await this.deps.pages.check({ target, traces, range, reads });
      const matches = await this.deps.pages.matchesOf({ target, traces: checked.toJudge, reads });
      for (const match of matches) await this.deps.dispatch(this.itemOf({ row, target, match }));
      page = {
        checked: traces.length,
        matched: checked.matched,
        alreadyJudged: checked.alreadyJudged,
        sent: matches.length,
      };
    }
    // Saved last: a crash before this sends the same page again under the same ids.
    await this.deps.backfills.advance({
      ...key,
      cursor,
      readAll: findBackfillDay({ range, cursor }).length === 0,
      page,
      nowMs: this.now(),
    });
  }

  /** The next stored traces, newest first within one day, and where the walk stands after them. */
  private async nextTraces({
    row,
    range,
    limit,
  }: {
    row: BackfillRecord;
    range: Readonly<{ from: number; to: number }>;
    limit: number;
  }): Promise<{ traces: TraceCandidate[]; cursor: BackfillCursor }> {
    const { projectId } = row;
    const finished = { traces: [], cursor: { occurredAt: range.from, traceId: "" } };
    let cursor = row.cursor;
    let [day] = findBackfillDay({ range, cursor });
    while (day) {
      const before = cursor && cursor.traceId !== "" ? { before: cursor } : {};
      const traces = await this.deps.traces.listTraceCandidates({
        projectId,
        ...day,
        limit,
        ...before,
      });
      const last = traces.at(-1);
      if (last && traces.length === limit) {
        return { traces, cursor: { occurredAt: last.occurredAt, traceId: last.traceId } };
      }
      if (last) return { traces, cursor: afterBackfillDay(day) };
      if (day.from <= range.from) return finished;
      // One read finds the next day that holds traces, however many empty ones lie between.
      const [next] = await this.deps.traces.listTraceCandidates({
        projectId,
        from: range.from,
        to: day.from,
        limit: 1,
      });
      if (!next) return finished;
      cursor = { occurredAt: next.occurredAt + 1, traceId: "" };
      [day] = findBackfillDay({ range, cursor });
    }
    return finished;
  }

  private itemOf({
    row,
    target: { monitor, byConversation },
    match: { trace, match },
  }: {
    row: BackfillRecord;
    target: BackfillTarget;
    match: BackfillMatch;
  }): ExecuteEvaluationCommandData {
    return {
      tenantId: row.projectId,
      traceId: trace.traceId,
      evaluationId: backfillEvaluationId({ backfillId: row.id, traceId: trace.traceId }),
      evaluatorId: monitor.id,
      evaluatorType: monitor.checkType,
      evaluatorName: monitor.evaluator?.name ?? monitor.name,
      isGuardrail: false,
      occurredAt: trace.occurredAt,
      ...(byConversation && trace.conversationId ? { threadId: trace.conversationId } : {}),
      microbatch: match,
      backfill: { id: row.id, monitorRevision: row.monitorRevisionMs },
    };
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private wait(ms: number): Promise<void> {
    if (this.deps.wait) return this.deps.wait(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
