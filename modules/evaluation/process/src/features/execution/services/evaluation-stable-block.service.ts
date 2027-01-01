/**
 * Whether a judge call's stable block is worth a cache marker (ADR-249).
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { createHash } from "node:crypto";

import { promptCacheLifetimeMsOf } from "../../../rules/evaluation-prompt-cache.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";

/** The cache marker a call carries, and what to do once the provider answered it. */
export type StableBlockMarker = Readonly<{
  ttl?: EvaluationMonitorPromptCache["ttl"];
  /** Only a block the provider answered counts as sent; a refused call leaves no record. */
  answered: () => Promise<void>;
}>;

const UNMARKED: StableBlockMarker = { answered: async () => {} };

type EvaluationStableBlockDeps = Readonly<{
  /** Whether a monitor's stable block repeats; without it, no cache marker is sent. */
  stableBlocks?: Pick<MonitorErrorRateService, "stableBlockRepeats" | "stableBlockSent">;
}>;

export class EvaluationStableBlockService {
  static create(deps: EvaluationStableBlockDeps): EvaluationStableBlockService {
    return new EvaluationStableBlockService(deps);
  }

  private constructor(private readonly deps: EvaluationStableBlockDeps) {}

  /**
   * The marker a monitor's stable block earns: the rate's lifetime, kept only when the monitor sent
   * this same block within it, so a block that differs on every trace never pays the write premium.
   * None for a draft run or a request with no block.
   */
  async markerOf({
    projectId,
    monitorId,
    stableText,
    ttl,
  }: {
    projectId: string;
    monitorId: string | undefined;
    stableText: string;
    ttl: EvaluationMonitorPromptCache["ttl"];
  }): Promise<StableBlockMarker> {
    const { stableBlocks } = this.deps;
    if (!ttl || !stableText || monitorId === undefined || !stableBlocks) return UNMARKED;
    const digest = createHash("sha256").update(stableText).digest("hex");
    const block = { projectId, monitorId, digest };
    const withinMs = promptCacheLifetimeMsOf(ttl);
    const isRepeated = await stableBlocks.stableBlockRepeats({ ...block, withinMs });
    return {
      ...(isRepeated ? { ttl } : {}),
      answered: () => stableBlocks.stableBlockSent(block),
    };
  }
}
