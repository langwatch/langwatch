/**
 * Staff investigation reads over automation's sent alerts (ADR-202 platform functions): the
 * TriggerSent prune's runs and leftovers, and the alerts of triggers that read evaluations.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type {
  AutomationEvaluationAlertFire,
  AutomationEvaluationAlertFireQuery,
  AutomationTriggerSentRetention,
} from "@langwatch/automation-contract";
import { type ProcessStore, SCHEDULED_SINGLETON_PROJECT_ID } from "@langwatch/eventing";
import { Temporal, type Instant } from "@langwatch/time";

import {
  TRIGGER_SENT_PRUNE_INTENT,
  TRIGGER_SENT_RETENTION_MS,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
  triggerSentPruneSchema,
  triggerSentRetentionStateSchema,
} from "../eventing/trigger-sent-retention.process.ts";
import type { TriggerSentCensusRepository } from "../repositories/trigger-sent-census.repository.ts";
import type { AutomationEvaluationTriggerFilter } from "./automation-evaluation-trigger-filter.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The prune runs on one scheduled singleton, keyed by its own process name. */
const PRUNE_REF = {
  processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
  projectId: SCHEDULED_SINGLETON_PROJECT_ID,
  processKey: TRIGGER_SENT_RETENTION_PROCESS_NAME,
} as const;

export class AutomationOpsReadsService {
  static create(deps: {
    census: TriggerSentCensusRepository;
    processStore: Pick<ProcessStore, "findByRef" | "findMessagesByRef">;
    evaluationFilters: AutomationEvaluationTriggerFilter;
    now: () => Instant;
  }): AutomationOpsReadsService {
    return new AutomationOpsReadsService(deps);
  }

  private constructor(
    private readonly deps: Parameters<typeof AutomationOpsReadsService.create>[0],
  ) {}

  async getTriggerSentRetention(): Promise<AutomationTriggerSentRetention> {
    const before = this.deps.now().subtract({ milliseconds: TRIGGER_SENT_RETENTION_MS });
    const [instance, messages, count] = await Promise.all([
      this.deps.processStore.findByRef({ ref: PRUNE_REF }),
      this.deps.processStore.findMessagesByRef({ ref: PRUNE_REF }),
      this.deps.census.countRetention({ before }),
    ]);
    const state = triggerSentRetentionStateSchema.safeParse(instance?.state);
    const prunes = messages.filter((message) => message.intentType === TRIGGER_SENT_PRUNE_INTENT);
    const finished = prunes.flatMap((message) => {
      if (message.status !== "dispatched") return [];
      const payload = triggerSentPruneSchema.safeParse(message.payload);
      return payload.success ? [payload.data.scheduledFor] : [];
    });
    return {
      retentionDays: TRIGGER_SENT_RETENTION_MS / DAY_MS,
      lastWakeAt: state.success ? state.data.lastPruneAt : null,
      nextWakeAt: instance?.nextWakeAt ?? null,
      prunes: {
        dispatched: prunes.filter((message) => message.status === "dispatched").length,
        pending: prunes.filter((message) => message.status === "pending").length,
        retrying: prunes.filter((message) => message.status === "pending" && message.attempts > 0)
          .length,
        dead: prunes.filter((message) => message.status === "dead").length,
      },
      lastFinishedPruneAt: finished.length === 0 ? null : Math.max(...finished),
      rows: count.rows,
      expiredRows: count.expiredRows,
      prunableRows: count.prunableRows,
      oldestRowAt: count.oldestCreatedAt?.epochMilliseconds ?? null,
    };
  }

  /** Triggers that fired on traces in the range, kept when their filters read evaluations. */
  async findEvaluationAlertFires({
    since,
    until,
    limit,
  }: AutomationEvaluationAlertFireQuery): Promise<AutomationEvaluationAlertFire[]> {
    if (until <= since || limit <= 0) return [];
    const range = {
      since: Temporal.Instant.fromEpochMilliseconds(since),
      until: Temporal.Instant.fromEpochMilliseconds(until),
    };
    const fired = await this.deps.census.findTraceFiredTriggers(range);
    const triggerIds = fired
      .filter((trigger) => this.deps.evaluationFilters.readsEvaluations(trigger))
      .map((trigger) => trigger.triggerId);
    return this.deps.census.findTraceFires({ triggerIds, ...range, limit });
  }
}
