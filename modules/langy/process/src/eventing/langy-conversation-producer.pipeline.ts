/**
 * The `langy_conversation_processing` pipeline as a PRODUCER registers it. One definition, two
 * registrations.
 */
import type { AppendStore, StateProjectionStore } from "@langwatch/eventing";
import type {
  LangyConversationStateData,
  LangyConversationTurnData,
  LangyMessageProjectionRecord,
  LangyTurnAdmissionCapability,
} from "@langwatch/langy-contract";

import { UnavailableLangyWorkerChannel } from "../channels/unavailable.langy-worker.channel.ts";
import type { LangySessionKeyService } from "../features/session-key/services/langy-session-key.service.ts";
import type { LangyTokenBufferRedisRepository } from "../repositories/redis/redis.langy-token-buffer.repository.ts";
import type { LangyTurnHandoffRedisRepository } from "../repositories/redis/redis.langy-turn-handoff.repository.ts";
import type { LangyPullRequestsOpenedRecord } from "../rules/langy-ci-follow-up.rules.ts";
import type { LangyTitleGenerator } from "../services/langy-title-generator.service.ts";
import { LangyWorkerMetricsNullService } from "../services/langy-worker-metrics-null.service.ts";
import type { LangyAnalyticsEventProjectionRecord } from "./langy-analytics-event.projection.ts";
import { EventingLangyConversationAdapter } from "./langy-conversation-runtime.pipeline.ts";
import type { LangyConversationUpdateChannel } from "./langy-conversation.subscriber.ts";

/** Why every stand-in below refuses, in the process's own words. */
function producerOnly(processName: string, capability: string): Error {
  return new Error(
    `${processName} registered the langy_conversation_processing pipeline as a producer only, so it cannot ${capability}. This work belongs to the worker that drains the pipeline.`,
  );
}

/** A state projection store that cannot fold, because this process consumes nothing. */
class ProducerOnlyStateProjectionStore<TState> implements StateProjectionStore<TState> {
  constructor(
    private readonly processName: string,
    private readonly name: string,
  ) {}

  get(): Promise<never> {
    return Promise.reject(producerOnly(this.processName, `read the ${this.name} projection`));
  }

  store(): Promise<never> {
    return Promise.reject(producerOnly(this.processName, `write the ${this.name} projection`));
  }
}

/** An append store that cannot append, for the same reason. */
class ProducerOnlyAppendStore<TRow> implements AppendStore<TRow> {
  constructor(
    private readonly processName: string,
    private readonly name: string,
  ) {}

  append(): Promise<never> {
    return Promise.reject(producerOnly(this.processName, `append to the ${this.name} projection`));
  }
}

/**
 * Builds the Langy conversation definition for a process that only sends commands on it.
 * `processName` names the refusal, so a stand-in reached by accident says which process reached it
 * rather than reporting an anonymous failure.
 */
function buildLangyConversationProducerPipeline(input: {
  processName: string;
}): ReturnType<EventingLangyConversationAdapter["buildProcessing"]> {
  const { processName } = input;
  const refuse = (capability: string) => (): Promise<never> =>
    Promise.reject(producerOnly(processName, capability));

  const broadcast: LangyConversationUpdateChannel = {
    broadcastToTenant: refuse("broadcast a conversation update"),
  };
  const admissions: Pick<LangyTurnAdmissionCapability, "confirmAccepted" | "release"> = {
    confirmAccepted: refuse("confirm a turn admission"),
    release: refuse("release a turn admission"),
  };
  const buffer: Pick<
    LangyTokenBufferRedisRepository,
    "liveness" | "appendStatus" | "markError" | "markEnd"
  > = {
    liveness: refuse("read a turn's live buffer"),
    appendStatus: refuse("append a turn status frame"),
    markError: refuse("mark a turn errored"),
    markEnd: refuse("end a turn's live buffer"),
  };
  const handoffStore: Pick<LangyTurnHandoffRedisRepository, "read" | "stash" | "isStopped"> = {
    read: refuse("read a turn handoff"),
    stash: refuse("stash a turn handoff"),
    isStopped: refuse("read a turn's stop marker"),
  };
  const sessionKeys: Pick<LangySessionKeyService, "mintForUser" | "revoke" | "isRetired"> = {
    mintForUser: refuse("mint a session key"),
    revoke: refuse("revoke a session key"),
    isRetired: refuse("check a session key"),
  };
  const titleGenerator: LangyTitleGenerator = refuse("generate a conversation title");
  const localConnectTurn = {
    presence: () => ({
      getByConversationId: refuse("read a folder's presence"),
      readOwedConnectTurn: refuse("read an owed connect turn"),
      settleOwedConnectTurn: refuse("settle an owed connect turn"),
    }),
    turns: { start: refuse("start an owed connect turn") },
  };
  const guidedOnboarding = {
    reader: { getByProject: refuse("read a project's guided onboarding") },
    facts: {
      recordTurnFailed: refuse("record a guided onboarding turn failure"),
      recordFirstMessageSeen: refuse("record a person's first answer from Langy"),
    },
  };

  return EventingLangyConversationAdapter.create({
    langyConversationProjectionStore:
      new ProducerOnlyStateProjectionStore<LangyConversationStateData>(
        processName,
        "langy conversation",
      ),
    langyConversationTurnProjectionStore:
      new ProducerOnlyStateProjectionStore<LangyConversationTurnData>(
        processName,
        "langy conversation turn",
      ),
    langyPullRequestStore: new ProducerOnlyAppendStore<LangyPullRequestsOpenedRecord>(
      processName,
      "langy pull request",
    ),
    langyMessageProjectionStore: new ProducerOnlyAppendStore<LangyMessageProjectionRecord>(
      processName,
      "langy message",
    ),
    langyAnalyticsEventProjectionStore:
      new ProducerOnlyAppendStore<LangyAnalyticsEventProjectionRecord>(
        processName,
        "langy analytics event",
      ),
    broadcast,
    admissions,
    buffer,
    handoffStore,
    // The agent manager is dispatched to by the process manager and by the
    // liveness subscriber, both of which are the consumer's. The feature's own
    // unavailable adapter is the honest seat: it answers "not reachable"
    // rather than inventing a dispatch outcome.
    worker: UnavailableLangyWorkerChannel.create(LangyWorkerMetricsNullService.create()),
    turnHolder: UnavailableLangyWorkerChannel.create(LangyWorkerMetricsNullService.create()),
    titleGenerator,
    sessionKeys,
    localConnectTurn,
    guidedOnboarding,
    webPush: {
      users: { getNotificationPreference: refuse("read a notification preference") },
      projects: { findSummaryById: refuse("read a project for a notification") },
      notifications: { requestWebPushDelivery: refuse("request a Web Push delivery") },
    },
  }).buildProcessing();
}

/** The Langy conversation definition as a command-only producer sees it. */
export class RedisLangyConversationProducerRepository {
  static create(options: { processName: string }): RedisLangyConversationProducerRepository {
    return new RedisLangyConversationProducerRepository(options);
  }

  private constructor(private readonly options: { processName: string }) {}

  build(): ReturnType<typeof buildLangyConversationProducerPipeline> {
    return buildLangyConversationProducerPipeline(this.options);
  }
}
