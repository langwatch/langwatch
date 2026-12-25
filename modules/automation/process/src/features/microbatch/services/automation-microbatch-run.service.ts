import {
  classifyLangWatchQLRunRefusal,
  type AnalyticsApi,
  type LangWatchQLRunCaller,
  type LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import {
  NOTIFY_TRIGGER_ACTIONS,
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  TRIGGER_QUERY_SUBJECTS,
  type TriggerMatchPlan,
  type TriggerQuerySubject,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { AutomationMicrobatchQueueRepository } from "../../../repositories/automation-microbatch-queue.repository.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../../../repositories/automation-trace-trigger-catalogue.repository.ts";
import {
  matchedTriggerMicrobatchSlots,
  TRIGGER_MICROBATCH_PASS_SIZE,
  TRIGGER_MICROBATCH_PASSES_PER_RUN,
  TRIGGER_MICROBATCH_TICK_MS,
  triggerMicrobatchFate,
  triggerMicrobatchPassSplit,
  triggerMicrobatchWindowOf,
  type TriggerMicrobatchEntry,
  type TriggerMicrobatchFate,
} from "../../../rules/automation-microbatch.rules.ts";
import { triggerMatchPathFor } from "../../../rules/trigger-match-path.rules.ts";
import { isTraceSampledIn } from "../../../rules/trigger-sample.rules.ts";
import { triggerQueryDigest } from "../../../rules/trigger-settlement.rules.ts";
import { withAddedConditions } from "../../../rules/trigger-statement.rules.ts";
import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";
import type { AutomationQueryRefusals } from "../../query-refusal/services/automation-query-refusal-late.service.ts";
import type { AutomationTriggerMatchRecorder } from "../../settlement/services/automation-trigger-match-dispatcher.service.ts";

const logger = createLogger("langwatch:automation:microbatch-run");

type Queued = Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>;

/** A trigger the run checks: the row and its stored statement and micro-batch plan. */
type MicrobatchTrigger = Readonly<{
  trigger: TriggerSummary;
  query: string;
  plan: TriggerMatchPlan;
}>;

/** Which slots one trigger's passes matched and which failed. */
type TriggerPassOutcome = Readonly<{ matched: Set<string>; failed: Set<string> }>;

type AutomationMicrobatchRunDeps = Readonly<{
  queue: AutomationMicrobatchQueueRepository;
  triggers: Pick<AutomationTraceTriggerCatalogueRepository, "findActiveTraceTriggersForProject">;
  /** Leaves out a trigger whose evaluation is gone, until the deleted fact deletes it. */
  monitorGate: Pick<TriggerMonitorGateService, "findWithLiveSubject">;
  queryFlag: TriggerQueryFlag;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveSavedBackgroundQueryProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "hydrateLangWatchQLTextPage"
  >;
  traces: Pick<TraceApi, "findExistingTraceIds">;
  triggerMatches: AutomationTriggerMatchRecorder;
  /** Pauses a trigger whose query the privacy settings refuse two ticks in a row. */
  refusals: AutomationQueryRefusals;
  now?: () => number;
}>;

/**
 * A pass that could not ask at all: the project is past its per-minute LangWatchQL limit, or its
 * caller or privacy policy could not be read. The run stops; its ids stay due and count no tick.
 */
class TriggerMicrobatchHaltedError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "TriggerMicrobatchHaltedError";
  }
}

/**
 * One project's trigger micro-batch run: per subject, the oldest queued ids checked with one page
 * pass of each micro-batch trigger's statement as the project, each match recorded with the mark
 * settlement trusts, the rest let go or kept. Spec: trigger-query-microbatch.feature.
 */
export class AutomationMicrobatchRunService {
  static create(deps: AutomationMicrobatchRunDeps): AutomationMicrobatchRunService {
    return new AutomationMicrobatchRunService(deps);
  }

  private constructor(private readonly deps: AutomationMicrobatchRunDeps) {}

  /** The projects holding queued ids, for the tick to send one run each. */
  listQueuedProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.deps.queue.findProjects({ limit });
  }

  async runProject({ projectId }: { projectId: string }): Promise<void> {
    const startedAt = this.now();
    // Off and unreadable look alike, so neither clears the queues: they expire with the queue TTL.
    if (await this.deps.queryFlag.isOn(projectId)) {
      const triggers = await this.microbatchTriggers(projectId);
      let caller: Promise<LangWatchQLRunCaller> | undefined;
      const callerOf = () => (caller ??= this.callerOf(projectId));
      try {
        for (const subject of TRIGGER_QUERY_SUBJECTS) {
          const own = triggers.filter(({ plan }) => plan.subject === subject);
          if (own.length === 0) await this.deps.queue.clear({ projectId, subject });
          else await this.drain({ projectId, subject, triggers: own, startedAt, callerOf });
        }
      } catch (error) {
        if (!(error instanceof TriggerMicrobatchHaltedError)) throw error;
        logger.warn(
          { projectId, error: error.message },
          "The project's trigger micro-batch stopped before it could read; its ids stay due",
        );
      }
    }
    await this.deps.queue.settleProject({ projectId, now: this.now() });
  }

  private async microbatchTriggers(projectId: string): Promise<MicrobatchTrigger[]> {
    const triggers = await this.deps.monitorGate.findWithLiveSubject({
      projectId,
      triggers: await this.deps.triggers.findActiveTraceTriggersForProject(projectId),
    });
    return triggers.flatMap((trigger) => {
      const path = triggerMatchPathFor({ trigger, queryFlagOn: true });
      if (path.kind !== "microbatch" || !trigger.query) return [];
      return [{ trigger, query: trigger.query, plan: path.plan }];
    });
  }

  private async callerOf(projectId: string): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveSavedBackgroundQueryProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /** Up to a few batches of the oldest due ids; a batch short of the size ends the run. */
  private async drain(input: {
    projectId: string;
    subject: TriggerQuerySubject;
    triggers: readonly MicrobatchTrigger[];
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<void> {
    const key = { projectId: input.projectId, subject: input.subject };
    for (let pass = 0; pass < TRIGGER_MICROBATCH_PASSES_PER_RUN; pass++) {
      const due = await this.deps.queue.takeDue({
        ...key,
        now: input.startedAt,
        limit: TRIGGER_MICROBATCH_PASS_SIZE,
      });
      const unreadable = due.filter((queued) => !queued.entry).map((queued) => queued.slot);
      await this.deps.queue.remove({ ...key, slots: unreadable });
      const batch = due.filter((queued): queued is Queued => queued.entry !== undefined);
      if (batch.length > 0) await this.runBatch({ ...input, batch });
      if (due.length < TRIGGER_MICROBATCH_PASS_SIZE) return;
    }
  }

  /** Every trigger over one batch, then each id let go, kept or expired. */
  private async runBatch(input: {
    projectId: string;
    subject: TriggerQuerySubject;
    triggers: readonly MicrobatchTrigger[];
    batch: readonly Queued[];
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<void> {
    const { projectId, subject, batch } = input;
    const matched = new Set<string>();
    const reads: ReadonlySet<string>[] = [];
    const failed = new Set<string>();
    // Read before the passes: a trace projected only after a pass read nothing was never checked.
    const projected =
      subject === "traces" ? await this.projectedOf({ projectId, batch }) : new Set<string>();
    for (const microbatch of input.triggers) {
      const outcome = await this.matchPass({ ...input, microbatch, entries: batch });
      for (const slot of outcome.failed) failed.add(slot);
      for (const slot of await this.record({ projectId, microbatch, batch, outcome })) {
        failed.add(slot);
      }
      for (const slot of outcome.matched) matched.add(slot);
      reads.push(outcome.matched);
    }
    const { leaving, retried, expired } = fatesOf({ subject, batch, reads, failed, projected });
    if (expired > 0) {
      logger.info(
        { projectId, subject, ids: expired },
        "Trigger micro-batch ids left the queue unmatched after their last tick",
      );
    }
    const key = { projectId, subject };
    await this.deps.queue.retire({ ...key, slots: leaving });
    // Due again half a tick on, so this run's later batches skip them and the next tick reads them.
    await this.deps.queue.retry({
      ...key,
      entries: retried,
      dueAt: input.startedAt + TRIGGER_MICROBATCH_TICK_MS / 2,
    });
    logger.debug(
      { projectId, subject, ids: batch.length, matched: matched.size, failed: failed.size },
      "Trigger micro-batch batch done",
    );
  }

  /** One trigger's page pass over the ids; a refused or cut page is read again as smaller ones. */
  private async matchPass(input: {
    projectId: string;
    microbatch: MicrobatchTrigger;
    entries: readonly Queued[];
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<TriggerPassOutcome> {
    const { entries } = input;
    let page: LangWatchQLTextPage | undefined;
    let failure: unknown;
    try {
      page = await this.readPage(input);
    } catch (error) {
      if (error instanceof TriggerMicrobatchHaltedError) throw error;
      failure = error;
    }
    if (page?.isComplete) {
      await this.resetRefusal(input);
      return {
        matched: matchedTriggerMicrobatchSlots({ rows: page.rows, queued: entries }),
        failed: new Set(),
      };
    }
    const split = triggerMicrobatchPassSplit({
      size: entries.length,
      ...(page ? {} : { error: failure }),
    });
    if (split.kind === "split") return this.matchParts({ ...input, size: split.size });
    await this.reportRefusal({ ...input, failure });
    logger.warn(
      {
        projectId: input.projectId,
        triggerId: input.microbatch.trigger.id,
        ids: entries.length,
        error: failure instanceof Error ? failure.message : failure,
      },
      "A trigger's micro-batch pass failed; its ids count one tick",
    );
    return { matched: new Set(), failed: new Set(entries.map(({ slot }) => slot)) };
  }

  /** An accepted pass that cannot reset an earlier refusal halts, so the ids are read again. */
  private async resetRefusal(input: {
    projectId: string;
    microbatch: MicrobatchTrigger;
  }): Promise<void> {
    try {
      await this.deps.refusals.clear({
        projectId: input.projectId,
        trigger: refusedTriggerOf(input.microbatch),
      });
    } catch (error) {
      throw new TriggerMicrobatchHaltedError(error);
    }
  }

  /** A pass the privacy settings refused is recorded; one they could not be read for halts. */
  private async reportRefusal(input: {
    projectId: string;
    microbatch: MicrobatchTrigger;
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
    failure: unknown;
  }): Promise<void> {
    const { protections } = await input.callerOf();
    const refusal = classifyLangWatchQLRunRefusal({ error: input.failure, protections });
    if (refusal.kind === "unverified") throw new TriggerMicrobatchHaltedError(input.failure);
    if (refusal.kind !== "withheld") return;
    await this.deps.refusals.record({
      projectId: input.projectId,
      trigger: refusedTriggerOf(input.microbatch),
      gates: refusal.gates,
      at: input.startedAt,
    });
  }

  /** The ids read again as passes of `size`, their outcomes joined. */
  private async matchParts(input: {
    projectId: string;
    microbatch: MicrobatchTrigger;
    entries: readonly Queued[];
    startedAt: number;
    callerOf: () => Promise<LangWatchQLRunCaller>;
    size: number;
  }): Promise<TriggerPassOutcome> {
    const { entries, size } = input;
    const total: TriggerPassOutcome = { matched: new Set(), failed: new Set() };
    for (let start = 0; start < entries.length; start += size) {
      const part = await this.matchPass({ ...input, entries: entries.slice(start, start + size) });
      for (const slot of part.matched) total.matched.add(slot);
      for (const slot of part.failed) total.failed.add(slot);
    }
    return total;
  }

  /** The page pass over the ids' traces as the project, hydrated with the statement's calls. */
  private async readPage(input: {
    microbatch: MicrobatchTrigger;
    entries: readonly Queued[];
    callerOf: () => Promise<LangWatchQLRunCaller>;
  }): Promise<LangWatchQLTextPage> {
    let caller: LangWatchQLRunCaller;
    try {
      caller = await input.callerOf();
      await this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: caller.project.id });
    } catch (error) {
      throw new TriggerMicrobatchHaltedError(error);
    }
    const { project, protections } = caller;
    const { query, plan } = input.microbatch;
    // Backfill and audit results never fire: the guard runs in ClickHouse as it does in memory.
    const sql =
      plan.subject === "evaluations"
        ? withAddedConditions({ sql: query, plan, extra: [TRIGGER_EVALUATION_ORIGIN_GUARD] })
        : query;
    const calls = this.deps.analytics.validateLangWatchQL({
      projectId: project.id,
      protections,
      sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
    return this.deps.analytics.hydrateLangWatchQLTextPage({
      project,
      protections,
      sql,
      calls,
      traceIds: [...new Set(input.entries.map(({ entry }) => entry.traceId))],
      window: triggerMicrobatchWindowOf(input.entries.map(({ entry }) => entry)),
      isInstantEvalsEnabled: false,
    });
  }

  /**
   * Records one match per matched trace, marked so settlement does not confirm it in memory. Its
   * time is the queued id's, so a resent match lands on the same idempotency key. Returns the
   * slots whose match could not be recorded.
   */
  private async record(input: {
    projectId: string;
    microbatch: MicrobatchTrigger;
    batch: readonly Queued[];
    outcome: TriggerPassOutcome;
  }): Promise<string[]> {
    const { trigger } = input.microbatch;
    const byTrace = new Map<string, Queued[]>();
    for (const queued of input.batch) {
      if (!input.outcome.matched.has(queued.slot)) continue;
      byTrace.set(queued.entry.traceId, [...(byTrace.get(queued.entry.traceId) ?? []), queued]);
    }
    const unrecorded: string[] = [];
    for (const [traceId, queued] of byTrace) {
      if (!isTraceSampledIn({ trigger, traceId })) continue;
      try {
        await this.deps.triggerMatches.send({
          tenantId: input.projectId,
          occurredAt: Math.min(...queued.map(({ entry }) => entry.occurredAt)),
          triggerId: trigger.id,
          traceId,
          action: trigger.action,
          actionClass: NOTIFY_TRIGGER_ACTIONS.has(trigger.action) ? "notify" : "persist",
          traceDebounceMs: trigger.traceDebounceMs,
          notificationCadence: trigger.notificationCadence,
          confirmedBy: "microbatch",
          ...(trigger.query ? { checkedQuery: triggerQueryDigest(trigger.query) } : {}),
        });
      } catch (error) {
        logger.warn(
          {
            projectId: input.projectId,
            triggerId: trigger.id,
            traceId,
            error: error instanceof Error ? error.message : error,
          },
          "A trigger micro-batch match could not be recorded; it is matched again next tick",
        );
        unrecorded.push(...queued.map(({ slot }) => slot));
      }
    }
    return unrecorded;
  }

  /** Which of the batch's traces are in trace_summaries; none when the read fails. */
  private async projectedOf({
    projectId,
    batch,
  }: {
    projectId: string;
    batch: readonly Queued[];
  }): Promise<ReadonlySet<string>> {
    if (batch.length === 0) return new Set();
    try {
      const existing = await this.deps.traces.findExistingTraceIds({
        projectId,
        traceIds: [...new Set(batch.map(({ entry }) => entry.traceId))],
      });
      return new Set(existing);
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : error },
        "Could not read which micro-batch traces are projected; they count one tick",
      );
      return new Set();
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

function refusedTriggerOf({ trigger, query }: MicrobatchTrigger): { id: string; query: string } {
  return { id: trigger.id, query };
}

/**
 * Each queued id's fate. A trace projected before the passes was read by every pass; a result was
 * when every pass matched it or it was seen a tick earlier. Matched by only some passes, it is
 * read once more, since an earlier pass may have run before it was projected.
 */
function fatesOf(input: {
  subject: TriggerQuerySubject;
  batch: readonly Queued[];
  reads: readonly ReadonlySet<string>[];
  failed: ReadonlySet<string>;
  projected: ReadonlySet<string>;
}): { leaving: string[]; retried: Queued[]; expired: number } {
  const leaving: string[] = [];
  const retried: Queued[] = [];
  let expired = 0;
  for (const queued of input.batch) {
    const fate = fateOf({ ...input, queued });
    if (fate === "leave" || fate === "expire") {
      leaving.push(queued.slot);
      if (fate === "expire") expired++;
      continue;
    }
    const ticks = queued.entry.ticks + 1;
    const seen = fate === "seen" ? { seen: true as const } : {};
    retried.push({ ...queued, entry: { ...queued.entry, ticks, ...seen } });
  }
  return { leaving, retried, expired };
}

function fateOf(input: {
  subject: TriggerQuerySubject;
  queued: Queued;
  reads: readonly ReadonlySet<string>[];
  failed: ReadonlySet<string>;
  projected: ReadonlySet<string>;
}): TriggerMicrobatchFate | "seen" {
  const { queued, subject } = input;
  const hasFailed = input.failed.has(queued.slot);
  const readBy = input.reads.filter((read) => read.has(queued.slot)).length;
  const isProjected = input.projected.has(queued.entry.traceId);
  const isRead =
    subject === "traces"
      ? isProjected
      : readBy === input.reads.length || queued.entry.seen === true;
  if (!hasFailed && isRead) return "leave";
  if (!hasFailed && readBy > 0) return "seen";
  return triggerMicrobatchFate({ subject, isProjected, hasFailed, ticks: queued.entry.ticks });
}
