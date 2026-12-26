import { setTimeout as sleep } from "node:timers/promises";

import { type TriggerSummary, UNCLAIMED_TRIGGER_ACTIONS } from "@langwatch/automation-contract";
import { DispatchError, isCapacityRefusal, pMapLimited } from "@langwatch/eventing";
import { refusesRetry } from "@langwatch/group-queue";
import { createLogger, createWarnThrottle } from "@langwatch/observability";

import type { AutomationSettlementLedgerRepository } from "../../../repositories/automation-settlement-ledger.repository.ts";
import type { AutomationSettlementTraceRepository } from "../../../repositories/automation-settlement-read.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import { derivePersistCapDay, persistCapBucketInstant } from "../../../rules/persist-cap.rules.ts";
import { isCustomerConfigurationRefusal } from "../../../rules/settlement-refusal.rules.ts";
import type { AutomationHolds } from "../../../services/automation-owner-hold.service.ts";
import type { AutomationProjectDirectory } from "../../../services/automation.service.ts";
import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";
import type { AutomationPersistActionService } from "../../runaway/services/persist-action.service.ts";
import type { AutomationSettlementMatchConfirmation } from "./automation-settlement-match-confirmation.service.ts";
import type { AutomationSettlementObservability } from "./automation-settlement-observability.service.ts";
import { TriggerSettlementSubjectGateService } from "./trigger-settlement-subject-gate.service.ts";

const logger = createLogger("langwatch:automation:settlement-persistence");
const CONFIRM_CONCURRENCY = 4;
const REFUSAL_LOG_WINDOW_MS = 60 * 60 * 1000;
const CLAIM_RETRY_DELAYS_MS = [200, 500];

type PersistenceComposition = {
  automation: AutomationSettlementLedgerRepository;
  /** Whether the automation waits for its personal project's owner (ADR-272). */
  holds: Pick<AutomationHolds, "isHeld">;
  projects: AutomationProjectDirectory;
  traces: AutomationSettlementTraceRepository;
  confirmation: AutomationSettlementMatchConfirmation;
  persistActions: AutomationPersistActionService;
  /** Where the evaluation a trigger follows up on stands, rechecked at send time. */
  monitorGate: Pick<TriggerMonitorGateService, "classify">;
  clock: AutomationClock;
  observability: AutomationSettlementObservability;
};

type PersistPage = {
  projectId: string;
  triggerId: string;
  trigger: TriggerSummary;
  project: { id: string; name: string; slug: string };
  cap: number;
  /** UTC days whose breach this page already reported; a replayed page can span several. */
  breachReportedDays: Set<number>;
  unclaimed: string[];
  retryableFailures: unknown[];
  /** Traces the micro-batch matched in ClickHouse: not confirmed again in memory. */
  confirmedByMicrobatch: ReadonlySet<string>;
  /** The digest of the query each trace was checked against. */
  checkedQueries: Readonly<Record<string, string>>;
  /** When each trace id last fired, for fires older than the reuse window. */
  lapsedFires: ReadonlyMap<string, number>;
  /** A delivery after the first: a write may already have landed without its claim. */
  redelivered: boolean;
};

export class TriggerSettlementPersistenceService {
  private readonly refusalLog = createWarnThrottle(REFUSAL_LOG_WINDOW_MS);
  private readonly subjects: TriggerSettlementSubjectGateService;

  private constructor(private readonly composition: PersistenceComposition) {
    this.subjects = TriggerSettlementSubjectGateService.create(composition);
  }

  static create(composition: PersistenceComposition): TriggerSettlementPersistenceService {
    return new TriggerSettlementPersistenceService(composition);
  }

  async dispatch(input: {
    projectId: string;
    triggerId: string;
    traceIds: string[];
    confirmedTraceIds?: readonly string[];
    checkedQueries?: Readonly<Record<string, string>>;
    redelivered?: boolean;
  }): Promise<void> {
    const trigger = await this.tryGetTrigger(input);
    if (!trigger) {
      return;
    }
    const skip = await this.subjects.classifySkip({ ...input, trigger, intent: "persist" });
    if (skip) return;

    const uniqueTraceIds = [...new Set(input.traceIds)];
    const remaining = await this.unsentTraceIds({
      trigger,
      projectId: input.projectId,
      uniqueTraceIds,
    });
    if (remaining.length === 0) {
      return;
    }

    const project = await this.composition.projects.findById(input.projectId);
    if (!project) {
      throw new DispatchError({
        message: `project ${input.projectId} not found at dispatch time`,
        retryable: false,
      });
    }
    if (await this.composition.holds.isHeld(trigger)) return;

    const page: PersistPage = {
      projectId: input.projectId,
      triggerId: input.triggerId,
      trigger,
      project,
      cap: await this.composition.automation.resolvePersistDailyCap(input.projectId),
      breachReportedDays: new Set(),
      unclaimed: [],
      retryableFailures: [],
      confirmedByMicrobatch: new Set(input.confirmedTraceIds ?? []),
      checkedQueries: input.checkedQueries ?? {},
      lapsedFires: await this.lapsedFiresOf({ trigger, projectId: input.projectId, remaining }),
      redelivered: input.redelivered ?? false,
    };

    await pMapLimited({
      items: remaining,
      concurrency: CONFIRM_CONCURRENCY,
      fn: async (traceId) => {
        try {
          await this.dispatchTrace(page, traceId);
        } catch (error) {
          this.recordTraceFailure(page, traceId, error);
        }
      },
    });

    this.throwIfPageShouldRetry(page, remaining.length);
  }

  /** A label write is idempotent and may be taken off and put back, so it holds no claim. */
  private async unsentTraceIds(input: {
    trigger: TriggerSummary;
    projectId: string;
    uniqueTraceIds: string[];
  }): Promise<string[]> {
    if (UNCLAIMED_TRIGGER_ACTIONS.has(input.trigger.action)) return input.uniqueTraceIds;
    const alreadySent = await this.composition.automation.filterSendClaimed({
      triggerId: input.trigger.id,
      traceIds: input.uniqueTraceIds,
      projectId: input.projectId,
    });

    return input.uniqueTraceIds.filter((traceId) => !alreadySent.has(traceId));
  }

  /** A reused trace id writes rows of its own, never ones an earlier fire already added. */
  private async lapsedFiresOf(input: {
    trigger: TriggerSummary;
    projectId: string;
    remaining: string[];
  }): Promise<ReadonlyMap<string, number>> {
    if (UNCLAIMED_TRIGGER_ACTIONS.has(input.trigger.action)) return new Map();
    return this.composition.automation.findLapsedSends({
      triggerId: input.trigger.id,
      traceIds: input.remaining,
      projectId: input.projectId,
    });
  }

  private async tryGetTrigger(input: {
    projectId: string;
    triggerId: string;
    traceIds: string[];
  }): Promise<TriggerSummary | null> {
    const triggers = await this.composition.automation.findActiveTraceTriggersForProject(
      input.projectId,
    );
    const trigger = triggers.find(({ id }) => id === input.triggerId) ?? null;
    if (!trigger) {
      logger.info(
        {
          projectId: input.projectId,
          triggerId: input.triggerId,
          pageSize: input.traceIds.length,
        },
        "Trigger gone / deactivated since match — dropping persist dispatch",
      );
    }

    return trigger;
  }

  private async dispatchTrace(page: PersistPage, traceId: string): Promise<void> {
    const foldState = await this.composition.traces.findSummary({
      projectId: page.projectId,
      traceId,
    });
    if (!foldState) {
      logger.debug(
        { projectId: page.projectId, triggerId: page.triggerId, traceId },
        "Trace fold gone before persist dispatch — skipping match",
      );

      return;
    }

    const confirmed = await this.composition.confirmation.confirms({
      trigger: page.trigger,
      projectId: page.projectId,
      traceId,
      foldState,
      ...(page.confirmedByMicrobatch.has(traceId) ? { confirmedBy: "microbatch" as const } : {}),
      checkedQuery: page.checkedQueries[traceId],
    });
    if (!confirmed) {
      return;
    }

    const unclaimed = UNCLAIMED_TRIGGER_ACTIONS.has(page.trigger.action);
    if (!unclaimed && !(await this.allowedByDailyCeiling(page, traceId, foldState.occurredAt))) {
      return;
    }

    await this.composition.persistActions.dispatch({
      trigger: page.trigger,
      traceId,
      tenantId: page.projectId,
      project: page.project,
      occurredAtMs: foldState.occurredAt,
      lapsedFireAtMs: page.lapsedFires.get(traceId),
      redelivered: page.redelivered,
    });
    if (!unclaimed) await this.claimDispatch(page, traceId);
  }

  /**
   * Counts the match against the UTC day its trace occurred (#8893), so a
   * replayed backlog fills each past day's ceiling instead of today's.
   */
  private async allowedByDailyCeiling(
    page: PersistPage,
    traceId: string,
    occurredAtMs: number,
  ): Promise<boolean> {
    const bucketAt = persistCapBucketInstant({ occurredAtMs, now: this.composition.clock.now() });
    const slot = await this.composition.automation.consumePersistCapSlot({
      projectId: page.projectId,
      triggerId: page.triggerId,
      dedupKey: `${page.projectId}/${page.triggerId}:persist:${traceId}`,
      now: bucketAt,
      cap: page.cap,
    });
    if (slot.allowed) {
      return true;
    }

    logger.warn(
      {
        projectId: page.projectId,
        triggerId: page.triggerId,
        traceId,
        count: slot.count,
        cap: slot.cap,
      },
      "Automation passed its daily match ceiling — skipping this match for its trace's UTC day",
    );
    const day = derivePersistCapDay(bucketAt);
    if (page.breachReportedDays.has(day)) {
      return false;
    }
    page.breachReportedDays.add(day);

    try {
      await this.composition.automation.handlePersistCapBreach({
        trigger: page.trigger,
        projectId: page.projectId,
        count: slot.count,
        cap: slot.cap,
        skipped: slot.skipped,
        day,
      });
    } catch (error) {
      this.capture(error, {
        projectId: page.projectId,
        triggerId: page.triggerId,
        phase: "persist-cap-breach",
      });
    }

    return false;
  }

  private async claimDispatch(page: PersistPage, traceId: string): Promise<void> {
    const attempts = CLAIM_RETRY_DELAYS_MS.length + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        await this.composition.automation.claimSend({
          triggerId: page.triggerId,
          traceId,
          projectId: page.projectId,
        });

        return;
      } catch (error) {
        const waitMs = CLAIM_RETRY_DELAYS_MS[attempt];
        if (waitMs !== void 0) {
          await sleep(waitMs);
          continue;
        }

        page.unclaimed.push(traceId);
        this.capture(error, {
          projectId: page.projectId,
          triggerId: page.triggerId,
          traceId,
          attempts,
          phase: "claimSend-post-persist-dispatch",
        });
      }
    }
  }

  private recordTraceFailure(page: PersistPage, traceId: string, error: unknown): void {
    const retryable = !refusesRetry(error);
    if (!retryable && isCustomerConfigurationRefusal(error)) {
      const suppressedRefusals = this.refusalLog.claim({
        key: `${page.triggerId}:${error.code}`,
        now: this.composition.clock.now().epochMilliseconds,
      });
      if (suppressedRefusals === undefined) return;
      logger.warn(
        {
          projectId: page.projectId,
          triggerId: page.triggerId,
          traceId,
          code: error.code,
          fault: error.fault,
          error,
          suppressedRefusals,
        },
        "Persist dispatch refused by the automation's saved configuration; not retrying",
      );

      return;
    }

    if (retryable) {
      page.retryableFailures.push(error);

      return;
    }

    this.capture(error, {
      projectId: page.projectId,
      triggerId: page.triggerId,
      traceId,
      phase: "persist-dispatch-terminal",
    });
  }

  private throwIfPageShouldRetry(page: PersistPage, pageSize: number): void {
    if (page.retryableFailures.length === 0) {
      return;
    }

    if (page.unclaimed.length > 0) {
      this.composition.observability.capture(
        new Error("Persist page retry re-runs traces that hold no claim"),
        {
          projectId: page.projectId,
          triggerId: page.triggerId,
          pageSize,
          unclaimed: page.unclaimed,
          phase: "persist-page-retry-unclaimed",
        },
      );
    }

    // An ordinary failure spends the page's attempt; only a page refused for capacity alone waits.
    const representative =
      page.retryableFailures.find((failure) => !isCapacityRefusal(failure)) ??
      page.retryableFailures[0];
    logger.warn(
      {
        projectId: page.projectId,
        triggerId: page.triggerId,
        failed: page.retryableFailures.length,
        pageSize,
        error: representative,
      },
      "Persist page had retryable failures. Retrying the page; claimed traces no-op on the retry",
    );

    throw representative;
  }

  /** Reported once, through the process's error capture. */
  private capture(error: unknown, context: Record<string, unknown>): void {
    const handled = error instanceof Error ? error : new Error(String(error));
    this.composition.observability.capture(handled, context);
  }
}
