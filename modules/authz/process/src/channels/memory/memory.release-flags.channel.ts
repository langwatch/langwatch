import {
  type FeatureFlagApi,
  type FeatureFlagKey,
  type FeatureFlagState,
  type FeatureFlagTarget,
  pickFlagDefinition,
  pickTargetOrganizationId,
} from "@langwatch/feature-flag-contract";

/** Release flags in memory, per organisation: `isEnabled` is off until a test releases one. */
export class MemoryReleaseFlagsChannel implements Pick<
  FeatureFlagApi,
  "isEnabled" | "resolveEnabledState"
> {
  readonly #set = new Map<string, FeatureFlagState>();

  private constructor() {}

  static create(): MemoryReleaseFlagsChannel {
    return new MemoryReleaseFlagsChannel();
  }

  release({ flag, organizationId }: { flag: FeatureFlagKey; organizationId: string }): void {
    this.#set.set(releaseKey({ flag, organizationId }), "on");
  }

  withhold({ flag, organizationId }: { flag: FeatureFlagKey; organizationId: string }): void {
    this.#set.set(releaseKey({ flag, organizationId }), "off");
  }

  makeUnreadable({ flag, organizationId }: { flag: FeatureFlagKey; organizationId: string }): void {
    this.#set.set(releaseKey({ flag, organizationId }), "unreadable");
  }

  /** A target naming no organisation is never released, as a tenant-less read fails closed. */
  async isEnabled(flagKey: FeatureFlagKey, target: FeatureFlagTarget): Promise<boolean> {
    const organizationId = pickTargetOrganizationId(target);
    if (organizationId === undefined) return false;
    return this.#set.get(releaseKey({ flag: flagKey, organizationId })) === "on";
  }

  /** At the registry default until a test sets one. */
  async resolveEnabledState(
    flagKey: FeatureFlagKey,
    target: FeatureFlagTarget,
  ): Promise<FeatureFlagState> {
    const organizationId = pickTargetOrganizationId(target);
    if (organizationId === undefined) return "off";
    const state = this.#set.get(releaseKey({ flag: flagKey, organizationId }));
    return state ?? (pickFlagDefinition(flagKey)?.defaultValue ? "on" : "off");
  }
}

function releaseKey({ flag, organizationId }: { flag: string; organizationId: string }): string {
  return `${organizationId}\u0000${flag}`;
}
