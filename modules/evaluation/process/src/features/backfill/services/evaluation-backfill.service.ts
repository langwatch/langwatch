import { LangWatchQLRateLimitedError } from "@langwatch/analytics-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type OnlineEvaluationBackfill,
  OnlineEvaluationBackfillAmountRequiredError,
  OnlineEvaluationBackfillChangedError,
  OnlineEvaluationBackfillNotFoundError,
  type OnlineEvaluationBackfillPreview,
  OnlineEvaluationBackfillPreviewBusyError,
  type OnlineEvaluationBackfillPreviewInput,
  OnlineEvaluationBackfillRefusedError,
  OnlineEvaluationBackfillRunningError,
  type OnlineEvaluationBackfillStartInput,
  type OnlineEvaluationBackfillState,
  type OnlineEvaluationBackfillStateInput,
  type OnlineEvaluationBackfillStopInput,
  OnlineEvaluationsEditorNotEnabledError,
} from "@langwatch/evaluation-contract";
import {
  type EvaluatorEngine,
  judgeEngineOnSettings,
  PII_DETECTION_EVALUATOR,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import {
  type MonitorApi,
  type MonitorWithEvaluator,
  withoutQueryOnlyPrecondition,
} from "@langwatch/monitor-contract";
import type { CheckPreconditions, TraceApi, TraceCandidate } from "@langwatch/trace-contract";

import type {
  BackfillRecord,
  EvaluationBackfillRepository,
} from "../../../repositories/evaluation-backfill.repository.ts";
import type { EvaluationRetentionLookup } from "../../../repositories/evaluation.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  estimateInputOf,
  findAverageCost,
  paysJudge,
} from "../../../rules/evaluation-backfill-price.rules.ts";
import {
  BACKFILL_EXACT_LIMIT,
  BACKFILL_PAGE_SIZE,
  BACKFILL_PRICE_WINDOW_MS,
  type BackfillEligibility,
  backfillEligibilityOf,
  backfillRangeOf,
  backfillRevisionOf,
  backfillSampleStep,
  type BackfillTarget,
  backfillToJudgeOf,
  shareOfStored,
} from "../../../rules/evaluation-backfill.rules.ts";
import {
  type ResolvedEvaluatorVersion,
  resolvedVersionOf,
} from "../../../rules/evaluation-resolved-version.rules.ts";
import type { OnlineEvaluationEstimateService } from "../../estimate/services/online-evaluation-estimate.service.ts";
import { EvaluatorSettingsService } from "../../evaluators/services/evaluator-settings.service.ts";
import {
  DRAFT_PRECONDITION_SCAN,
  type EvaluationDraftPreconditionService,
} from "../../execution/services/evaluation-draft-precondition.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";
import type {
  BackfillPageCheck,
  EvaluationBackfillPageService,
} from "./evaluation-backfill-page.service.ts";

/** Pages of a preview read at once. */
const PREVIEW_PAGES_AT_ONCE = 3;
const BACKFILL_KSUID_RESOURCE = "backfill";

type Member = Readonly<{ id: string }>;

/** How the evaluation judges: its version, engine and settings, as the judge call resolves them. */
type Judge = Readonly<{
  resolved: ResolvedEvaluatorVersion;
  engine: EvaluatorEngine | null;
  settings: Record<string, unknown> | null | undefined;
}>;

type EvaluationBackfillDeps = Readonly<{
  backfills: Pick<EvaluationBackfillRepository, "create" | "find" | "findLatest" | "end">;
  flag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "getById">;
  traces: Pick<
    TraceApi,
    "countTraceCandidates" | "findTraceCandidateSample" | "resolveViewerProtections"
  >;
  retention: Pick<EvaluationRetentionLookup, "findRetentionDays">;
  results: Pick<OnlineEvaluationResultsRepository, "findBuckets">;
  estimates: Pick<OnlineEvaluationEstimateService, "estimate">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
  pages: Pick<EvaluationBackfillPageService, "openReads" | "check">;
  /** Which matches the evaluation's kept conditions let through, as its runs decide it. */
  preconditions: Pick<EvaluationDraftPreconditionService, "pickInTime">;
  /** Whether PII detection's price is accepted: without it LangWatch would pay for every trace. */
  privacy: Pick<DataPrivacyApi, "getPiiCheckTerms">;
  now?: () => number;
}>;

/**
 * What a member does with a backfill: see what it would judge and cost, start it, follow it and
 * stop it. ADR-277. @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
export class EvaluationBackfillService {
  static create(deps: EvaluationBackfillDeps): EvaluationBackfillService {
    return new EvaluationBackfillService(deps, EvaluatorSettingsService.create());
  }

  private constructor(
    private readonly deps: EvaluationBackfillDeps,
    private readonly settings: EvaluatorSettingsService,
  ) {}

  /** The evaluation's newest backfill, and why it cannot be backfilled when it cannot. */
  async getState(
    { projectId, monitorId }: OnlineEvaluationBackfillStateInput,
    by: Member,
  ): Promise<OnlineEvaluationBackfillState> {
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    const eligibility = await this.eligibilityOf(monitor);
    const [latest] = await this.deps.backfills.findLatest({ projectId, monitorId });
    return {
      backfill: latest ? await this.shownTo({ row: latest, by }) : null,
      refusal: eligibility.kind === "refused" ? eligibility.refusal : null,
    };
  }

  async preview(
    input: OnlineEvaluationBackfillPreviewInput,
    by: Member,
  ): Promise<OnlineEvaluationBackfillPreview> {
    const { target, range } = await this.openedFor(input);
    const { projectId } = input;
    const storedTraces = await this.deps.traces.countTraceCandidates({ projectId, ...range });
    const { traces, checked } = await this.countedSample({ target, range, storedTraces });
    const found = checked.toJudge.length;
    const meeting = await this.meetingConditions({ target, by, ...checked });
    const { count, precision, isOverLimit } = backfillToJudgeOf({
      found,
      ...meeting,
      sampled: traces.length,
      storedTraces,
    });
    const judge = await this.judgeOf(target);
    const pays = paysJudge(judge.engine);
    const costPerCallUsd = pays ? await this.costPerCall({ target, judge, by }) : 0;
    return {
      ...range,
      revision: backfillRevisionOf(target.monitor),
      unit: target.byConversation ? "conversation" : "trace",
      storedTraces,
      toJudge: { count, precision },
      alreadyJudged: shareOfStored({
        found: checked.alreadyJudged,
        sampled: traces.length,
        storedTraces,
      }),
      mostlyJudgedByAnotherVersion: meeting.judgedByAnotherVersion * 2 > meeting.met,
      paysJudge: pays,
      costPerCallUsd,
      estimatedCostUsd: costPerCallUsd === null ? null : costPerCallUsd * count,
      isOverLimit,
    };
  }

  async start(
    input: OnlineEvaluationBackfillStartInput,
    by: Member,
  ): Promise<OnlineEvaluationBackfill> {
    const { target, range } = await this.openedFor(input);
    const { projectId, monitorId, expected } = input;
    if (input.revision !== backfillRevisionOf(target.monitor)) {
      throw new OnlineEvaluationBackfillChangedError();
    }
    const pays = paysJudge((await this.judgeOf(target)).engine);
    if (pays && input.limitUsd === null) throw new OnlineEvaluationBackfillAmountRequiredError();
    const id = generate(BACKFILL_KSUID_RESOURCE).toString();
    const isStarted = await this.deps.backfills.create({
      id,
      projectId,
      monitorId,
      evaluatorVersion: target.monitor.evaluator?.version ?? null,
      monitorRevisionMs: target.monitor.updatedAt.getTime(),
      fromMs: range.from,
      toMs: range.to,
      expected,
      limitUsd: pays ? input.limitUsd : null,
      createdById: by.id,
      createdAtMs: this.now(),
    });
    if (!isStarted) throw new OnlineEvaluationBackfillRunningError();
    return this.shownTo({ row: await this.getRow({ projectId, id }), by });
  }

  /** Stops it for good; one that ended already is answered as it ended. */
  async stop(
    { projectId, monitorId, backfillId: id }: OnlineEvaluationBackfillStopInput,
    by: Member,
  ): Promise<OnlineEvaluationBackfill> {
    const row = await this.getRow({ projectId, id });
    if (row.monitorId !== monitorId) throw new OnlineEvaluationBackfillNotFoundError();
    await this.deps.backfills.end({
      projectId,
      id,
      status: "stopped",
      reason: "user",
      nowMs: this.now(),
    });
    return this.shownTo({ row: await this.getRow({ projectId, id }), by });
  }

  /** PII detection that is on may have no accepted price, and then judges no stored traces. */
  private async eligibilityOf(monitor: MonitorWithEvaluator): Promise<BackfillEligibility> {
    const eligibility = backfillEligibilityOf(monitor);
    if (eligibility.kind === "refused") return eligibility;
    if (resolvedVersionOf(monitor).evaluatorType !== PII_DETECTION_EVALUATOR) return eligibility;
    const { terms } = await this.deps.privacy.getPiiCheckTerms({ projectId: monitor.projectId });
    if (terms.kind !== "not_accepted") return eligibility;
    return { kind: "refused", refusal: "pii_price_not_accepted" };
  }

  /** The evaluation, when it can be backfilled, and the range from the date asked for. */
  private async openedFor({
    projectId,
    monitorId,
    from,
  }: OnlineEvaluationBackfillPreviewInput): Promise<{
    target: BackfillTarget;
    range: { from: number; to: number };
  }> {
    await this.assertEditorOn(projectId);
    const eligibility = await this.eligibilityOf(
      await this.deps.monitors.getById({ projectId, id: monitorId }),
    );
    if (eligibility.kind === "refused") {
      throw new OnlineEvaluationBackfillRefusedError({ refusal: eligibility.refusal });
    }
    const { target } = eligibility;
    const [retentionDays = 0] = await this.deps.retention.findRetentionDays({
      tenantId: projectId,
      table: "trace_analytics",
    });
    return { target, range: backfillRangeOf({ from, nowMs: this.now(), retentionDays, target }) };
  }

  /** The sample, or a refusal in the preview's own words when the project counts too often. */
  private async countedSample(input: Parameters<EvaluationBackfillService["checkedSample"]>[0]) {
    try {
      return await this.checkedSample(input);
    } catch (error) {
      if (!(error instanceof LangWatchQLRateLimitedError)) throw error;
      throw new OnlineEvaluationBackfillPreviewBusyError();
    }
  }

  /** Every stored trace checked when they are few, else an even sample of them. */
  private async checkedSample({
    target,
    range,
    storedTraces,
  }: {
    target: BackfillTarget;
    range: Readonly<{ from: number; to: number }>;
    storedTraces: number;
  }): Promise<{ traces: TraceCandidate[]; checked: BackfillPageCheck }> {
    const { projectId } = target.monitor;
    const everyNth = storedTraces <= BACKFILL_EXACT_LIMIT ? 1 : backfillSampleStep(storedTraces);
    const traces =
      storedTraces === 0
        ? []
        : await this.deps.traces.findTraceCandidateSample({
            projectId,
            ...range,
            everyNth,
            limit: BACKFILL_EXACT_LIMIT,
          });
    const ordered = traces.toSorted((left, right) => right.occurredAt - left.occurredAt);
    const reads = this.deps.pages.openReads({ projectId, budget: "backfill_preview" });
    const pages: BackfillPageCheck[] = [];
    const span = BACKFILL_PAGE_SIZE * PREVIEW_PAGES_AT_ONCE;
    for (let start = 0; start < ordered.length; start += span) {
      const group = ordered.slice(start, start + span);
      const parts = Array.from({ length: PREVIEW_PAGES_AT_ONCE }, (_, index) =>
        group.slice(index * BACKFILL_PAGE_SIZE, (index + 1) * BACKFILL_PAGE_SIZE),
      ).filter((part) => part.length > 0);
      pages.push(
        ...(await Promise.all(
          parts.map((part) => this.deps.pages.check({ target, traces: part, range, reads })),
        )),
      );
    }
    const sum = (of: (page: BackfillPageCheck) => number) =>
      pages.reduce((total, page) => total + of(page), 0);
    return {
      traces: ordered,
      checked: {
        matched: sum((page) => page.matched),
        alreadyJudged: sum((page) => page.alreadyJudged),
        toJudge: pages.flatMap((page) => page.toJudge),
        judgedByAnotherVersion: pages.flatMap((page) => page.judgedByAnotherVersion),
      },
    };
  }

  /**
   * How many of the matches meet the conditions their runs check after the query, on an even
   * share of them when they are many, and how many of those another version judged. The check
   * reads the text a run reads, and refuses a condition on an attribute restricted from the member.
   */
  private async meetingConditions({
    target: { monitor },
    by,
    toJudge,
    judgedByAnotherVersion,
  }: {
    target: BackfillTarget;
    by: Member;
    toJudge: readonly TraceCandidate[];
    judgedByAnotherVersion: readonly string[];
  }): Promise<{ met: number; checked: number; judgedByAnotherVersion: number }> {
    const found = toJudge.length;
    const all = {
      met: found,
      checked: found,
      judgedByAnotherVersion: judgedByAnotherVersion.length,
    };
    // As a run reads them once its query matched: without the mark a query's own save adds.
    const preconditions: unknown = withoutQueryOnlyPrecondition(monitor.preconditions);
    if (monitor.preconditionsAfterQuery !== true || preconditions == null) {
      return all;
    }
    // An older row can hold another shape, which no run reads as met.
    if (!Array.isArray(preconditions)) return { met: 0, checked: found, judgedByAnotherVersion: 0 };
    if (preconditions.length === 0) return all;
    const step = Math.max(1, found / DRAFT_PRECONDITION_SCAN);
    const traces = Array.from(
      { length: Math.min(found, DRAFT_PRECONDITION_SCAN) },
      (_, index) => toJudge[Math.floor(index * step)] ?? [],
    ).flat();
    const { projectId } = monitor;
    const { hiddenAttributes = [], policyUnresolved = false } =
      await this.deps.traces.resolveViewerProtections({ projectId, userId: by.id });
    const { ids, checked } = await this.deps.preconditions.pickInTime({
      projectId,
      preconditions: preconditions as CheckPreconditions,
      protections: {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        hiddenAttributes: hiddenAttributes.map(({ pattern }) => pattern),
        isContentPolicyUnreadable: policyUnresolved,
      },
      traceIds: traces.map(({ traceId }) => traceId),
      occurredAtMs: new Map(traces.map(({ traceId, occurredAt }) => [traceId, occurredAt])),
    });
    const atOther = new Set(judgedByAnotherVersion);
    return {
      met: ids.length,
      checked,
      judgedByAnotherVersion: ids.filter((traceId) => atOther.has(traceId)).length,
    };
  }

  private async judgeOf({ monitor }: BackfillTarget): Promise<Judge> {
    const resolved = resolvedVersionOf(monitor);
    const { settings } = this.settings.resolve({
      config: monitor.evaluator?.config as Record<string, unknown> | null,
      parameters: monitor.parameters as Record<string, unknown> | null,
      evaluatorRecordType: monitor.evaluator?.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    const engine = resolved.engine
      ? judgeEngineOnSettings({
          engine: resolved.engine,
          settings,
          isDecisionModel: isDecisionModelId,
        })
      : null;
    return { resolved, settings, engine };
  }

  /** The version's average over its recent results, else the draft estimate of one call. */
  private async costPerCall({
    target,
    judge,
    by,
  }: {
    target: BackfillTarget;
    judge: Judge;
    by: Member;
  }): Promise<number | null> {
    const { monitor } = target;
    const nowMs = this.now();
    const buckets = await this.deps.results.findBuckets({
      tenantId: monitor.projectId,
      monitorIds: [monitor.id],
      startMs: nowMs - BACKFILL_PRICE_WINDOW_MS,
      endMs: nowMs,
      granularity: "week",
      timeZone: "UTC",
      byVersion: true,
    });
    const [average] = findAverageCost({ buckets, version: judge.resolved.evaluatorVersion });
    if (average !== undefined) return average;
    const estimate = await this.deps.estimates.estimate(
      estimateInputOf({ ...target, ...judge }),
      by,
    );
    return estimate.valid ? estimate.costPerCallUsd : null;
  }

  private async getRow(key: { projectId: string; id: string }): Promise<BackfillRecord> {
    const [row] = await this.deps.backfills.find(key);
    if (!row) throw new OnlineEvaluationBackfillNotFoundError();
    return row;
  }

  /** The backfill as the member may see it: its amounts only with `cost:view`. */
  private async shownTo({
    row,
    by,
  }: {
    row: BackfillRecord;
    by: Member;
  }): Promise<OnlineEvaluationBackfill> {
    const { canSeeCosts } = await this.deps.traces.resolveViewerProtections({
      projectId: row.projectId,
      userId: by.id,
    });
    return {
      id: row.id,
      status: row.status,
      stopReason: row.stopReason,
      stopDetail: row.stopDetail,
      from: row.fromMs,
      to: row.toMs,
      reachedAt: row.cursor?.occurredAt ?? null,
      expected: row.expected,
      alreadyJudged: row.alreadyJudged,
      sent: row.sent,
      judged: row.judged,
      skipped: row.skipped,
      failed: row.failed,
      spentUsd: canSeeCosts === true ? row.spentUsd : null,
      limitUsd: canSeeCosts === true ? row.limitUsd : null,
      startedAt: row.createdAtMs,
      finishedAt: row.finishedAtMs,
    };
  }

  private async assertEditorOn(projectId: string): Promise<void> {
    if (!(await this.deps.flag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
