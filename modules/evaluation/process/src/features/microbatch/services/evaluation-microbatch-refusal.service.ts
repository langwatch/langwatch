import {
  classifyLangWatchQLRunRefusal,
  type LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";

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

  /**
   * Throws when the privacy policy is unreadable or the refusal cannot be recorded: the monitor's
   * traces stay due with no tick counted, and the run goes on to the next monitor. A refused end
   * check stops no monitor whose conversations also end by quiet minutes.
   */
  async failed(
    input: MonitorStatement &
      Readonly<{
        failure: unknown;
        /** The tick the run is for, however late it started. */
        tickAt: number;
        callerOf: () => Promise<LangWatchQLRunCaller>;
      }>,
  ): Promise<void> {
    const { protections } = await input.callerOf();
    const refusal = classifyLangWatchQLRunRefusal({ error: input.failure, protections });
    if (refusal.kind === "unverified") throw input.failure;
    if (refusal.kind !== "withheld") return;
    if (input.statement === "end" && input.monitor.conversation?.endsWhenQuiet) return;
    await this.record({ ...input, gates: refusal.gates });
  }

  private async record(
    input: MonitorStatement & Readonly<{ gates: readonly string[]; tickAt: number }>,
  ): Promise<void> {
    const { key, monitor, gates, tickAt } = input;
    const firstAt = await this.deps.queue.keepFirstRefusal({
      ...statementKeyOf(input),
      at: tickAt,
    });
    if (tickAt <= firstAt) return;
    await this.deps.lifecycle.monitorQueryRefused({
      ...key,
      occurredAt: tickAt,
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
