import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

const HOLD_FLAG = "ops_stored_retention_rewrites_held";

/**
 * Whether an operator holds the rewrites of stored rows to a new retention period. Held, a raise or
 * an apply waits and runs later. Spec: specs/retention-rewrite-hold.feature
 */
export class StoredRetentionHoldService {
  static create({
    featureFlags,
  }: {
    featureFlags: Pick<FeatureFlagApi, "resolveEnabledState">;
  }): StoredRetentionHoldService {
    return new StoredRetentionHoldService(featureFlags);
  }

  private constructor(private readonly featureFlags: Pick<FeatureFlagApi, "resolveEnabledState">) {}

  /** A switch that cannot be read counts as held: waiting loses nothing, a rewrite may. */
  async isHeld(): Promise<boolean> {
    return (await this.featureFlags.resolveEnabledState(HOLD_FLAG, { kind: "system" })) !== "off";
  }
}
