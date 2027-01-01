import {
  type FeatureFlagKey,
  type FeatureFlagState,
  type FeatureFlagTarget,
  pickTargetOrganizationId,
} from "@langwatch/feature-flag-contract";

import type { InstantEvalJudgeChannels } from "../instant-eval-judge.channels.ts";

/** Hosted model switches in memory, per organization: every one is off until a test sets it. */
export class MemoryInstantEvalHostedSwitchesChannel implements Pick<
  InstantEvalJudgeChannels["flags"],
  "resolveEnabledState"
> {
  readonly #set = new Map<string, FeatureFlagState>();

  private constructor() {}

  static create(): MemoryInstantEvalHostedSwitchesChannel {
    return new MemoryInstantEvalHostedSwitchesChannel();
  }

  set({
    flag,
    organizationId,
    state,
  }: {
    flag: FeatureFlagKey;
    organizationId: string;
    state: FeatureFlagState;
  }): void {
    this.#set.set(`${organizationId} ${flag}`, state);
  }

  async resolveEnabledState(
    flag: FeatureFlagKey,
    target: FeatureFlagTarget,
  ): Promise<FeatureFlagState> {
    return this.#set.get(`${pickTargetOrganizationId(target)} ${flag}`) ?? "off";
  }
}
