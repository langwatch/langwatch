/**
 * Nurturing's PostHog: one client per configured target, built on the first send, never at
 * construction. No target, no client and no send, as main's `trackServerEvent` without a key.
 */
import { createLogger } from "@langwatch/observability";
import { toDate } from "@langwatch/time";
import { PostHog } from "posthog-node";

import {
  type PostHogAliasInput,
  PostHogChannel,
  type PostHogEventInput,
  type PostHogGroupInput,
  type PostHogIdentifyInput,
  type ProductAnalyticsTarget,
} from "../posthog.channel.ts";
import type { SinkErrorReporter } from "./http.sink-failure-alerts.channel.ts";

const logger = createLogger("langwatch:nurturing:posthog");

interface HttpPostHogChannelOptions {
  readonly targets: () => ProductAnalyticsTarget[];
  /** Told of a flush posthog-node gave up on (after its own retries): `track` cannot throw. */
  readonly errorReporter?: SinkErrorReporter;
}

/** PostHog's batch path, as posthog-node posts every queued event to it. */
export const POSTHOG_BATCH_PATH = "/batch/";

export class HttpPostHogChannel extends PostHogChannel {
  #clients: PostHog[] | undefined;

  private constructor(
    private readonly targets: () => ProductAnalyticsTarget[],
    private readonly errorReporter: HttpPostHogChannelOptions["errorReporter"],
  ) {
    super();
  }

  static create(options: HttpPostHogChannelOptions): HttpPostHogChannel {
    return new HttpPostHogChannel(options.targets, options.errorReporter);
  }

  track({ userId, event, properties, uuid, timestamp }: PostHogEventInput): void {
    try {
      for (const client of this.clients()) {
        client.capture({
          distinctId: userId,
          event,
          properties,
          ...(uuid === undefined ? {} : { uuid }),
          ...(timestamp === undefined ? {} : { timestamp: toDate(timestamp) }),
        });
      }
    } catch (error) {
      logger.warn({ error, event }, "a product milestone did not reach PostHog");
    }
  }

  groupIdentify({ groupType, groupKey, properties }: PostHogGroupInput): void {
    try {
      for (const client of this.clients())
        client.groupIdentify({ groupType, groupKey, properties });
    } catch (error) {
      logger.warn({ error, groupType }, "a group's properties did not reach PostHog");
    }
  }

  alias({ userId, alias }: PostHogAliasInput): void {
    try {
      for (const client of this.clients()) client.alias({ distinctId: userId, alias });
    } catch (error) {
      logger.warn({ error }, "a person's earlier visits were not joined in PostHog");
    }
  }

  identify({ userId, properties }: PostHogIdentifyInput): void {
    try {
      for (const client of this.clients()) client.identify({ distinctId: userId, properties });
    } catch (error) {
      logger.warn({ error }, "a person's properties did not reach PostHog");
    }
  }

  override async close(): Promise<void> {
    await Promise.all((this.#clients ?? []).map((client) => client.shutdown()));
  }

  /** Logs the status only: posthog-node's error may hold the response, never logged. */
  private reportFlushFailure(error: unknown): void {
    const { status } = (error ?? {}) as { status?: unknown };
    const failure = error instanceof Error ? error : new Error(String(error));
    logger.error({ path: POSTHOG_BATCH_PATH, status }, "a PostHog flush was not taken");
    this.errorReporter?.capture(failure, { path: POSTHOG_BATCH_PATH, status });
  }

  private clients(): PostHog[] {
    this.#clients ??= this.targets().map((target) => {
      const client = new PostHog(target.key, target.host ? { host: target.host } : {});
      client.on("error", (error: unknown) => this.reportFlushFailure(error));
      return client;
    });

    return this.#clients;
  }
}
