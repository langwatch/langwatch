/**
 * Whether a judge call's stable block is worth a cache marker (ADR-249).
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { createHash } from "node:crypto";

import { promptCacheLifetimeMsOf } from "../../../rules/evaluation-prompt-cache.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";

/** A monitor's stable block, by the digest of its text as sent. */
export type StableBlock = { projectId: string; monitorId: string; digest: string };

type EvaluationStableBlockDeps = Readonly<{
  /** Whether a monitor's stable block repeats; without it, no cache marker is sent. */
  stableBlocks?: Pick<MonitorErrorRateService, "stableBlockRepeats" | "stableBlockSent">;
}>;

export class EvaluationStableBlockService {
  static create(deps: EvaluationStableBlockDeps): EvaluationStableBlockService {
    return new EvaluationStableBlockService(deps);
  }

  private constructor(private readonly deps: EvaluationStableBlockDeps) {}

  /** The monitor's stable block by digest; none for a draft run or a request with no block. */
  blockOf({
    projectId,
    monitorId,
    stableText,
  }: {
    projectId: string;
    monitorId: string | undefined;
    stableText: string;
  }): StableBlock | undefined {
    if (!stableText || monitorId === undefined) return undefined;
    return { projectId, monitorId, digest: createHash("sha256").update(stableText).digest("hex") };
  }

  /**
   * The marker's lifetime: the rate's pick, kept only when the monitor sent this same stable block
   * within that lifetime, so a block that differs on every trace, or returns after its cache
   * expired, never pays the write premium.
   */
  async ttlOf({
    block,
    ttl,
  }: {
    block: StableBlock | undefined;
    ttl: EvaluationMonitorPromptCache["ttl"];
  }): Promise<EvaluationMonitorPromptCache["ttl"]> {
    if (!ttl || !block || !this.deps.stableBlocks) return undefined;
    const withinMs = promptCacheLifetimeMsOf(ttl);
    return (await this.deps.stableBlocks.stableBlockRepeats({ ...block, withinMs }))
      ? ttl
      : undefined;
  }

  /** Only a block the provider answered counts as sent; a refused call leaves no record. */
  async sent(block: StableBlock): Promise<void> {
    await this.deps.stableBlocks?.stableBlockSent(block);
  }
}
