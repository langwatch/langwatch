import type { FeatureFlagApi, FeatureFlagKey } from "@langwatch/feature-flag-contract";

/** The operator's switches in memory: each is off until a test releases it. */
export class MemoryReleaseFlagsChannel implements Pick<FeatureFlagApi, "isEnabled"> {
  readonly #released = new Set<FeatureFlagKey>();

  private constructor() {}

  static create(): MemoryReleaseFlagsChannel {
    return new MemoryReleaseFlagsChannel();
  }

  release({ flag }: { flag: FeatureFlagKey }): void {
    this.#released.add(flag);
  }

  async isEnabled(flagKey: FeatureFlagKey): Promise<boolean> {
    return this.#released.has(flagKey);
  }
}
