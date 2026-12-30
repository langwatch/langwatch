import {
  type PostHogAliasInput,
  PostHogChannel,
  type PostHogEventInput,
  type PostHogGroupInput,
  type PostHogIdentifyInput,
} from "../posthog.channel.ts";

/**
 * The channel a deployment without a PostHog key gets, and suites use to
 * assert on what was tracked without a network call.
 */
export class MemoryPostHogChannel extends PostHogChannel {
  readonly tracked: PostHogEventInput[] = [];
  readonly groups: PostHogGroupInput[] = [];
  readonly identified: PostHogIdentifyInput[] = [];
  readonly aliased: PostHogAliasInput[] = [];

  private constructor() {
    super();
  }

  static create(): MemoryPostHogChannel {
    return new MemoryPostHogChannel();
  }

  track(input: PostHogEventInput): void {
    this.tracked.push(input);
  }

  groupIdentify(input: PostHogGroupInput): void {
    this.groups.push(input);
  }

  alias(input: PostHogAliasInput): void {
    this.aliased.push(input);
  }

  identify(input: PostHogIdentifyInput): void {
    this.identified.push(input);
  }
}
