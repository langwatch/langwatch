import {
  classifyLangWatchQLRunRefusal,
  type LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchMonitorKey,
  MicrobatchStatementKey,
} from "../../../repositories/evaluation-microbatch-queue.repository.ts";
import { MICROBATCH_TICK_MS } from "../../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";
import {
  MicrobatchRunHaltedError,
  type MicrobatchMonitor,
} from "./evaluation-microbatch-conversation-run.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-refusal");

/** Refusals nearer each other than this are one tick's. */
const NEXT_TICK_AFTER_MS = MICROBATCH_TICK_MS / 2;

type EvaluationMicrobatchRefusalDeps = Readonly<{
  queue: Pick<EvaluationMicrobatchQueueRepository, "keepFirstRefusal" | "clearRefusal">;
  lifecycle: Pick<EvaluationLifecycleService, "monitorQueryRefused">;
}>;

type MonitorStatement = Readonly<{
  key: MicrobatchMonitorKey;
  monitor: MicrobatchMonitor;
  statement: MicrobatchStatementKey["statement"];
}>;

/**
 * Tells a statement the privacy settings refuse from any other failed pass, and records the
 * monitor's as refused on the second tick in a row, which pauses it from monitor's side.
 * Spec: modules/evaluation/specs/online-evaluation-microbatch.feature
 */
export class EvaluationMicrobatchRefusalService {
  static create(deps: EvaluationMicrobatchRefusalDeps): EvaluationMicrobatchRefusalService {
    return new EvaluationMicrobatchRefusalService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchRefusalDeps) {}

  /** An accepted statement starts the count over; one that cannot be cleared halts the run. */
  async accepted(input: MonitorStatement): Promise<void> {
    try {
      await this.deps.queue.clearRefusal(statementKeyOf(input));
    } catch (error) {
      throw new MicrobatchRunHaltedError(error);
    }
  }

  /** Halts the run when the privacy policy is unreadable: the traces stay due, no tick counted. */
  async failed(
    input: MonitorStatement &
      Readonly<{
        failure: unknown;
        /** When the run started, so the passes of one run count as one tick. */
        startedAt: number;
        callerOf: () => Promise<LangWatchQLRunCaller>;
      }>,
  ): Promise<void> {
    const { protections } = await input.callerOf();
    const refusal = classifyLangWatchQLRunRefusal({ error: input.failure, protections });
    if (refusal.kind === "unverified") throw new MicrobatchRunHaltedError(input.failure);
    if (refusal.kind !== "withheld") return;
    try {
      await this.record({ ...input, gates: refusal.gates });
    } catch (error) {
      logger.error(
        { ...input.key, error: error instanceof Error ? error.message : String(error) },
        "An online evaluation the privacy settings refuse could not be recorded as refused",
      );
    }
  }

  private async record(
    input: MonitorStatement & Readonly<{ gates: readonly string[]; startedAt: number }>,
  ): Promise<void> {
    const { key, monitor, gates, startedAt } = input;
    const firstAt = await this.deps.queue.keepFirstRefusal({
      ...statementKeyOf(input),
      at: startedAt,
    });
    if (startedAt - firstAt < NEXT_TICK_AFTER_MS) return;
    await this.deps.lifecycle.monitorQueryRefused({
      ...key,
      occurredAt: startedAt,
      monitorRevision: monitor.revision,
      gates: [...gates],
      // A trace waits up to a tick for its first check, so the first one missed is that much older.
      stoppedAt: Math.max(0, firstAt - MICROBATCH_TICK_MS),
    });
  }
}

function statementKeyOf({ key, monitor, statement }: MonitorStatement): MicrobatchStatementKey {
  return { ...key, revision: monitor.revision, statement };
}
