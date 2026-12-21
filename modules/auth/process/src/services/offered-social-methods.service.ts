import type { FeatureFlagApi, FeatureFlagKey } from "@langwatch/feature-flag-contract";

/** Social methods held back by a release flag until it is on (ADR-268 decision 11). */
const RELEASE_FLAGS: Readonly<Record<string, FeatureFlagKey>> = {
  claude: "release_sign_in_with_claude",
};

/**
 * The social methods this deployment offers now: every mounted one, less any whose release flag
 * is off. Asked per request, so an operator's switch in Ops reaches the rail with no deploy.
 */
export class OfferedSocialMethodsService {
  static create(deps: {
    mounted: () => readonly string[];
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  }): OfferedSocialMethodsService {
    return new OfferedSocialMethodsService(deps);
  }

  private constructor(
    private readonly deps: {
      mounted: () => readonly string[];
      featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    },
  ) {}

  async find(): Promise<string[]> {
    const mounted = this.deps.mounted();
    const released = await Promise.all(mounted.map((id) => this.isReleased(id)));
    return mounted.filter((_, index) => released[index]);
  }

  /** The mounted ones a release flag still holds back: kept off the rail and out of Settings. */
  async findHeldBack(): Promise<string[]> {
    const offered = await this.find();
    return this.deps.mounted().filter((id) => !offered.includes(id));
  }

  /** Whether a method id is out of its release flag; one with no flag always is. */
  async isReleased(methodId: string): Promise<boolean> {
    const flag = Object.hasOwn(RELEASE_FLAGS, methodId) ? RELEASE_FLAGS[methodId] : undefined;
    if (flag === undefined) return true;
    return this.deps.featureFlags.isEnabled(flag, { kind: "system" });
  }
}
