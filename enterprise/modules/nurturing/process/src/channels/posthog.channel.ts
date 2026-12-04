import type { Instant } from "@langwatch/time";

/**
 * Nurturing's product-analytics sink: one fire-and-forget track call per
 * milestone. Separate from `modules/onboarding`'s PostHog channel: a
 * channel is per module, never shared across a module boundary.
 */
export interface PostHogEventInput {
  readonly userId: string;
  readonly event: string;
  readonly properties?: Record<string, unknown>;
  /** PostHog keeps one event per uuid, so a redelivered source event is counted once. */
  readonly uuid?: string;
  /** When it happened. With a fixed uuid, a replay then matches the first delivery exactly. */
  readonly timestamp?: Instant;
}

/** A person's properties, so PostHog learns them before any event names them. */
export interface PostHogIdentifyInput {
  readonly userId: string;
  readonly properties: Record<string, unknown>;
}

/** A PostHog group's properties, as main's checkout set its organization's. */
export interface PostHogGroupInput {
  readonly groupType: string;
  readonly groupKey: string;
  readonly properties: Record<string, unknown>;
}

/** An earlier anonymous id that is the same person as `userId`, so their histories merge. */
export interface PostHogAliasInput {
  readonly userId: string;
  readonly alias: string;
}

export abstract class PostHogChannel {
  /** Fire and forget, as `track`. */
  abstract alias(input: PostHogAliasInput): void;
  /** Fire and forget: a milestone that produced this event must not fail on it. */
  abstract track(input: PostHogEventInput): void;
  /** Fire and forget, as `track`. */
  abstract groupIdentify(input: PostHogGroupInput): void;
  /** Fire and forget, as `track`. */
  abstract identify(input: PostHogIdentifyInput): void;
  /** Flushes whatever is queued as the process stops; a channel that queues nothing keeps this. */
  async close(): Promise<void> {}
}

/** Where server-side product analytics goes: the PostHog project key, and its host. */
export type ProductAnalyticsTarget = Readonly<{ key: string; host?: string }>;
