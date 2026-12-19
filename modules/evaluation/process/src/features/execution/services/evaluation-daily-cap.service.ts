import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";

import type { EvaluationCostRepository } from "../../../repositories/evaluation-cost.repository.ts";
import type {
  DailySpendCharge,
  DailySpendHold,
  DailySpendKey,
  EvaluationDailySpendRepository,
} from "../../../repositories/evaluation-daily-spend.repository.ts";
import {
  DAILY_CAP_FACT_CLAIM_TTL_MS,
  DAILY_CAP_HOLD_TTL_MS,
  DAILY_CAP_LATE_SETTLE_MS,
  DAILY_CAP_SKIP,
  type DailyCapDay,
  dailyCapDayOf,
  fromNanoUsd,
  toNanoUsd,
} from "../../../rules/evaluation-daily-cap.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

/** Whether a run may call its judge: no cap applies, it holds part of the budget, or capped. */
export type DailyCapHold =
  | Readonly<{ kind: "uncapped"; day: string }>
  | Readonly<{ kind: "held"; key: DailySpendKey; holdId: string; spendId: string }>
  | Readonly<{ kind: "capped" }>;

type EvaluationDailyCapDeps = Readonly<{
  spend: EvaluationDailySpendRepository;
  costs: Pick<EvaluationCostRepository, "findMonitorSpend">;
  lifecycle: Pick<EvaluationLifecycleService, "onlineEvaluationCapped">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOn">;
  logger?: Logger;
}>;

type CapRefusal = Readonly<{
  key: DailySpendKey;
  day: DailyCapDay;
  capUsd: number;
  monitorRevision: number;
  /** One claim attempt: the run and a fresh id, so a recovered copy of the run is another owner. */
  owner: string;
  spentNanoUsd: number;
  exhausted: boolean;
  now: number;
}>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Behind release_online_evaluations_editor, holds part of a monitor's daily cap before its judge
 * call and counts what the call cost once it settles. A store that cannot be reached lets the run
 * through. ADR-241. Spec: modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
export class EvaluationDailyCapService {
  static create(deps: EvaluationDailyCapDeps): EvaluationDailyCapService {
    return new EvaluationDailyCapService(
      deps,
      deps.logger ?? createLogger("langwatch:evaluation:daily-cap"),
    );
  }

  private constructor(
    private readonly deps: EvaluationDailyCapDeps,
    private readonly logger: Logger,
  ) {}

  /** `spendId` names the cost the call settles under, so a retried call is not refused. */
  async hold({
    data,
    monitor,
    spendId,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: Pick<MonitorWithEvaluator, "id" | "dailyCapUsd" | "updatedAt">;
    spendId: string;
  }): Promise<DailyCapHold> {
    const now = nowEpochMs();
    const day = dailyCapDayOf(now);
    const uncapped: DailyCapHold = { kind: "uncapped", day: day.day };
    const capUsd = monitor.dailyCapUsd;
    if (capUsd === null || capUsd === undefined || data.isGuardrail) return uncapped;
    if (!(await this.deps.editorFlag.isOn(data.tenantId))) return uncapped;

    const key = { projectId: data.tenantId, monitorId: monitor.id, day: day.day };
    const holdId = data.evaluationId;
    let answer: DailySpendHold;
    try {
      answer = await this.holdOnce({ key, day, holdId, spendId, capUsd, now });
    } catch (error) {
      this.logger.warn(
        { ...key, error: errorText(error) },
        "The daily spend counter could not be read; the run goes ahead uncounted",
      );
      return uncapped;
    }
    if (answer.kind === "held") return { kind: "held", key, holdId, spendId };
    if (answer.kind === "unseeded") return uncapped;
    await this.recordCapped({
      key,
      day,
      capUsd,
      monitorRevision: monitor.updatedAt.getTime(),
      owner: `${holdId}:${generate("evaluation").toString()}`,
      spentNanoUsd: answer.spentNanoUsd,
      exhausted: answer.exhausted,
      now,
    });
    return { kind: "capped" };
  }

  /**
   * Whether the monitor's spend today leaves no room for another call: a hold asked and given
   * back at once, so a batch stops paging before it sends what its cap would skip (ADR-261).
   * A day spent records the capped fact, as a refused judge call does.
   */
  async isSpent({
    projectId,
    monitor,
  }: {
    projectId: string;
    monitor: Pick<MonitorWithEvaluator, "id" | "dailyCapUsd" | "updatedAt">;
  }): Promise<boolean> {
    const capUsd = monitor.dailyCapUsd;
    if (capUsd === null || capUsd === undefined) return false;
    const now = nowEpochMs();
    const day = dailyCapDayOf(now);
    const key = { projectId, monitorId: monitor.id, day: day.day };
    const holdId = `batch-probe:${generate("evaluation").toString()}`;
    let answer: DailySpendHold;
    try {
      answer = await this.holdOnce({ key, day, holdId, spendId: holdId, capUsd, now });
      if (answer.kind === "held") await this.deps.spend.release({ ...key, holdId });
    } catch (error) {
      this.logger.warn(
        { ...key, error: errorText(error) },
        "The daily spend counter could not be read; the batch goes on",
      );
      return false;
    }
    if (answer.kind !== "refused" || !answer.exhausted) return false;
    await this.recordCapped({
      key,
      day,
      capUsd,
      monitorRevision: monitor.updatedAt.getTime(),
      owner: `${holdId}:${generate("evaluation").toString()}`,
      spentNanoUsd: answer.spentNanoUsd,
      exhausted: true,
      now,
    });
    return true;
  }

  /**
   * Counts a fixed `usd` of work done for the monitor (ADR-264) once per `spendId`; false when
   * the cap has no room. No cap, the editor flag off or an unreachable store answer true, as a
   * judge call goes ahead then. A refusal records no capped fact: judge calls may still fit.
   */
  async charge({
    projectId,
    monitor,
    usd,
    spendId,
  }: {
    projectId: string;
    monitor: Pick<MonitorWithEvaluator, "id" | "dailyCapUsd">;
    usd: number;
    spendId: string;
  }): Promise<boolean> {
    const capUsd = monitor.dailyCapUsd;
    if (capUsd === null || capUsd === undefined) return true;
    if (!(await this.deps.editorFlag.isOn(projectId))) return true;
    const now = nowEpochMs();
    const day = dailyCapDayOf(now);
    const key = { projectId, monitorId: monitor.id, day: day.day };
    const charge = { ...key, spendId, nanoUsd: toNanoUsd(usd), capNanoUsd: toNanoUsd(capUsd), now };
    let answer: DailySpendCharge;
    try {
      answer = await this.deps.spend.charge(charge);
      if (answer.kind === "unseeded") {
        await this.seedDay({ key, day });
        answer = await this.deps.spend.charge(charge);
      }
    } catch (error) {
      this.logger.warn(
        { ...key, error: errorText(error) },
        "The daily spend counter could not be read; the charge goes ahead uncounted",
      );
      return true;
    }
    return answer.kind !== "refused";
  }

  /** Drops the hold and counts the cost once per spend id. Never throws. */
  async settle({
    hold,
    costUsd,
  }: {
    hold: DailyCapHold;
    costUsd: number | undefined;
  }): Promise<void> {
    if (hold.kind !== "held") return;
    try {
      const nanoUsd = toNanoUsd(costUsd ?? 0);
      const { key, holdId, spendId } = hold;
      await this.deps.spend.settle({ ...key, holdId, spendId, nanoUsd });
    } catch (error) {
      this.logger.warn(
        { ...hold.key, error: errorText(error) },
        "The judge call's cost could not be counted toward the daily cap",
      );
    }
  }

  /** Drops the hold of a call that failed, counting nothing. Never throws. */
  async release(hold: DailyCapHold): Promise<void> {
    if (hold.kind !== "held") return;
    try {
      await this.deps.spend.release({ ...hold.key, holdId: hold.holdId });
    } catch (error) {
      this.logger.warn(
        { ...hold.key, error: errorText(error) },
        "A daily cap hold was not dropped",
      );
    }
  }

  /** One hold; a missing counter is seeded first from the cost rows of runs held that day. */
  private async holdOnce({
    key,
    day,
    holdId,
    spendId,
    capUsd,
    now,
  }: {
    key: DailySpendKey;
    day: DailyCapDay;
    holdId: string;
    spendId: string;
    capUsd: number;
    now: number;
  }): Promise<DailySpendHold> {
    const hold = { ...key, holdId, spendId, capNanoUsd: toNanoUsd(capUsd), now };
    const answer = await this.deps.spend.hold({ ...hold, holdTtlMs: DAILY_CAP_HOLD_TTL_MS });
    if (answer.kind !== "unseeded") return answer;
    await this.seedDay({ key, day });
    return this.deps.spend.hold({ ...hold, holdTtlMs: DAILY_CAP_HOLD_TTL_MS });
  }

  /** Starts the day's counter from the cost rows of runs held that day. */
  private async seedDay({ key, day }: { key: DailySpendKey; day: DailyCapDay }): Promise<void> {
    const spent = await this.deps.costs.findMonitorSpend({
      projectId: key.projectId,
      monitorId: key.monitorId,
      capDay: day.day,
      from: day.startsAt,
      to: day.endsAt + DAILY_CAP_LATE_SETTLE_MS,
    });
    await this.deps.spend.seed({
      ...key,
      spentNanoUsd: toNanoUsd(spent.amount),
      calls: spent.calls,
      spendIds: spent.spendIds,
    });
  }

  /**
   * The first refusal by spend alone at this cap and monitor revision records the fact; a claim
   * whose worker died lapses. Never throws: the run stays skipped either way.
   */
  private async recordCapped(refusal: CapRefusal): Promise<void> {
    const { key, capUsd, monitorRevision, now } = refusal;
    this.logger.info(
      { ...key, capUsd, reason: DAILY_CAP_SKIP.reason },
      "Skipping evaluation: the online evaluation reached its daily cap",
    );
    if (!refusal.exhausted) return;
    const claim = {
      ...key,
      claim: `${toNanoUsd(capUsd)}:${monitorRevision}`,
      owner: refusal.owner,
    };
    try {
      const pending = { ...claim, now, pendingTtlMs: DAILY_CAP_FACT_CLAIM_TTL_MS };
      if (!(await this.deps.spend.claimCappedFact(pending))) return;
    } catch (error) {
      this.logger.warn(
        { ...key, error: errorText(error) },
        "The daily cap fact could not be claimed",
      );
      return;
    }
    try {
      await this.recordFact(refusal);
      await this.deps.spend.confirmCappedFact(claim);
    } catch (error) {
      this.logger.warn(
        { ...key, error: errorText(error) },
        "The daily cap fact was not recorded; the next capped run records it",
      );
      await this.deps.spend.releaseCappedFact(claim).catch(() => undefined);
    }
  }

  private recordFact(refusal: CapRefusal): Promise<void> {
    const { key, day, capUsd, monitorRevision, spentNanoUsd, now } = refusal;
    return this.deps.lifecycle.onlineEvaluationCapped({
      occurredAt: now,
      projectId: key.projectId,
      monitorId: key.monitorId,
      day: day.day,
      capUsd,
      monitorRevision,
      spentUsd: fromNanoUsd(spentNanoUsd),
      resumesAt: day.endsAt,
    });
  }
}
