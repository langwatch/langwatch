import {
  type AppendStore,
  createTenantId,
  Deferred,
  type RetentionPolicyResolver,
  type StateProjectionStore,
} from "@langwatch/eventing";
import { NotFoundError } from "@langwatch/handled-error";
import type {
  LangyConversationStateData,
  LangyConversationTurnData,
  LangyMessageProjectionRecord,
  LangyTurnAdmissionCapability,
} from "@langwatch/langy-contract";
import { nowInstant } from "@langwatch/time";

import type { LangyTurnHolder, LangyWorker } from "../channels/langy-worker.channel.ts";
import type { LangySessionKeyService } from "../features/session-key/services/langy-session-key.service.ts";
import { RedisLangyEffectRepository } from "../repositories/redis/redis.langy-effect.repository.ts";
import type { LangyTokenBufferRedisRepository } from "../repositories/redis/redis.langy-token-buffer.repository.ts";
import type { LangyTurnHandoffRedisRepository } from "../repositories/redis/redis.langy-turn-handoff.repository.ts";
import type { LangyPullRequestsOpenedRecord } from "../rules/langy-ci-follow-up.rules.ts";
import type { ControlTurnStarter } from "../rules/langy-local-session-contract.rules.ts";
import type { LangyTitleGenerator } from "../services/langy-title-generator.service.ts";
import type { LangyAnalyticsEventProjectionRecord } from "./langy-analytics-event.projection.ts";
import {
  buildLangyConversationPipeline,
  type LangyConversationDefinition,
} from "./langy-conversation.pipeline.ts";
import {
  createAgentTurnLivenessSubscriber,
  createLangyConversationUpdateBroadcastSubscriber,
  createLangyTurnAdmissionLifecycleSubscriber,
  type LangyConversationUpdateChannel,
} from "./langy-conversation.subscriber.ts";
import {
  createLangyFirstMessageSeenSubscriber,
  type LangyFirstMessageSeenFacts,
} from "./langy-first-message-seen.subscriber.ts";
import {
  createGuidedOnboardingTurnFailedSubscriber,
  type GuidedOnboardingFacts,
  type GuidedOnboardingReader,
} from "./langy-guided-onboarding-turn-failed.subscriber.ts";
import {
  createLocalConnectTurnSubscriber,
  type LocalConnectTurnPresence,
} from "./langy-local-connect-turn.subscriber.ts";
import {
  createLangyWebPushSubscriber,
  langyWebPushReaders,
  type LangyWebPushSubscriberDeps,
} from "./langy-web-push.subscriber.ts";

/** The command senders this pipeline's own effects need back. */
interface RedisLangyConversationRuntimeRepository {
  recordTurnHandoff(data: {
    tenantId: string;
    occurredAt: number;
    conversationId: string;
    turnId: string;
    token: string;
  }): Promise<void>;
  failAgentResponse(data: {
    tenantId: string;
    occurredAt: number;
    conversationId: string;
    turnId: string;
    error: string;
  }): Promise<void>;
  generateConversationTitle(data: {
    tenantId: string;
    occurredAt: number;
    conversationId: string;
    turnId: string;
    title: string;
    source: "auto";
    model: string;
  }): Promise<void>;
}

interface EventingLangyConversationAdapterOptions {
  /** Direct Postgres operational projection; deliberately bypasses Redis. */
  langyConversationProjectionStore: StateProjectionStore<LangyConversationStateData>;
  /** Direct Postgres per-turn operational projection. */
  langyConversationTurnProjectionStore: StateProjectionStore<LangyConversationTurnData>;
  /** Postgres rows of the pull requests Langy opened, one each. */
  langyPullRequestStore: AppendStore<LangyPullRequestsOpenedRecord>;
  /** Postgres per-message operational projection. */
  langyMessageProjectionStore: AppendStore<LangyMessageProjectionRecord>;
  /** Content-free ClickHouse event-grain analytics. */
  langyAnalyticsEventProjectionStore: AppendStore<LangyAnalyticsEventProjectionRecord>;
  /** Each tenant's retention for the analytics rows; a producer projects nothing and has none. */
  retention?: RetentionPolicyResolver;
  broadcast: LangyConversationUpdateChannel;
  /** Postgres-authoritative logical-send receipts and active-turn claims. */
  admissions: Pick<LangyTurnAdmissionCapability, "confirmAccepted" | "release">;
  buffer: Pick<
    LangyTokenBufferRedisRepository,
    "liveness" | "appendStatus" | "markError" | "markEnd"
  >;
  handoffStore: Pick<LangyTurnHandoffRedisRepository, "read" | "stash" | "isStopped">;
  worker: LangyWorker;
  turnHolder: LangyTurnHolder;
  titleGenerator: LangyTitleGenerator;
  sessionKeys: Pick<LangySessionKeyService, "mintForUser" | "revoke" | "isRetired">;
  /** The folder's owed connect turn (ADR-129); presence is read at handle time. */
  localConnectTurn: { presence: () => LocalConnectTurnPresence; turns: ControlTurnStarter };
  /** Onboarding's answer for a project; where failed turns and first answers are recorded. */
  guidedOnboarding: {
    reader: GuidedOnboardingReader;
    facts: GuidedOnboardingFacts & LangyFirstMessageSeenFacts;
  };
  /** Who a notification goes to and whether they want it, and notification's Web Push. */
  webPush: Pick<LangyWebPushSubscriberDeps, "users" | "projects" | "notifications">;
}

/**
 * Langy's conversation pipeline and the worker-facing capability that composes it. Langy writes its
 * low-latency operational projections directly to Postgres. `connectCommands` is the loop this
 * feature cannot close alone.
 */
export class EventingLangyConversationAdapter {
  static create(
    options: EventingLangyConversationAdapterOptions,
  ): EventingLangyConversationAdapter {
    return new EventingLangyConversationAdapter(options);
  }

  private readonly recordHandoff = new Deferred<
    (args: {
      projectId: string;
      conversationId: string;
      turnId: string;
      token: string;
    }) => Promise<void>
  >("langyRecordTurnHandoff");

  private readonly failTurn = new Deferred<
    (args: {
      projectId: string;
      conversationId: string;
      turnId: string;
      error: string;
    }) => Promise<void>
  >("langyFailTurn");

  private readonly saveTitle = new Deferred<
    (args: {
      projectId: string;
      conversationId: string;
      turnId: string;
      title: string;
      model: string;
    }) => Promise<void>
  >("langyGenerateTitle");

  private constructor(private readonly options: EventingLangyConversationAdapterOptions) {}

  buildProcessing(): LangyConversationDefinition {
    const options = this.options;
    const conversationStore = options.langyConversationProjectionStore;

    const effectPorts = RedisLangyEffectRepository.create({
      handoffStore: options.handoffStore,
      worker: options.worker,
      mintSessionKey: (input) => options.sessionKeys.mintForUser(input),
      revokeSessionKey: ({ apiKeyId, projectId }) =>
        options.sessionKeys.revoke({ apiKeyId, projectId }),
      isSessionKeyRetired: (input) => options.sessionKeys.isRetired(input),
      titleGenerator: options.titleGenerator,
      saveTitle: (args) => this.saveTitle.fn(args),
      failTurn: { failTurn: (args) => this.failTurn.fn(args) },
      markError: (args) => options.buffer.markError(args),
    });

    const conversationReader = {
      getById: async ({
        projectId,
        conversationId,
      }: {
        projectId: string;
        conversationId: string;
      }) => {
        const read = await conversationStore.get(conversationId, {
          tenantId: createTenantId(projectId),
          aggregateId: conversationId,
        });
        if (read.kind === "empty") {
          throw new NotFoundError("langy_conversation_not_found", {
            resource: "Langy conversation",
            id: conversationId,
          });
        }
        const { projection } = read;
        return {
          cursor: projection.cursor,
          status: projection.state.Status,
          currentTurnId: projection.state.CurrentTurnId,
          lastActivityAtMs: projection.state.LastActivityAt,
          ownerUserId: projection.state.UserId,
          isShared: projection.state.IsShared,
          visibility: projection.state.Visibility,
        };
      },
    };

    const livenessSubscriber = createAgentTurnLivenessSubscriber({
      buffer: options.buffer,
      conversations: conversationReader,
      failTurn: { failTurn: (args) => this.failTurn.fn(args) },
      turnDispatch: effectPorts.workerDispatch,
      recordHandoff: { recordTurnHandoff: (args) => this.recordHandoff.fn(args) },
      handoffStore: options.handoffStore,
      turnHolder: options.turnHolder,
    });
    const broadcastSubscriber = createLangyConversationUpdateBroadcastSubscriber({
      broadcast: options.broadcast,
      conversations: conversationReader,
    });
    const admissionLifecycleSubscriber = createLangyTurnAdmissionLifecycleSubscriber({
      admissions: options.admissions,
    });
    const guidedOnboardingTurnFailedSubscriber = createGuidedOnboardingTurnFailedSubscriber({
      guidedOnboarding: options.guidedOnboarding.reader,
      conversations: conversationReader,
      facts: options.guidedOnboarding.facts,
    });
    const firstMessageSeenSubscriber = createLangyFirstMessageSeenSubscriber({
      conversations: conversationReader,
      facts: options.guidedOnboarding.facts,
    });
    const localConnectTurnSubscriber = createLocalConnectTurnSubscriber({
      presence: options.localConnectTurn.presence,
      conversations: conversationReader,
      turns: options.localConnectTurn.turns,
    });

    const webPushSubscriber = createLangyWebPushSubscriber({
      ...langyWebPushReaders({
        conversations: conversationStore,
        turns: options.langyConversationTurnProjectionStore,
        handoffs: options.handoffStore,
      }),
      ...options.webPush,
    });

    return buildLangyConversationPipeline({
      langyConversationProjectionStore: conversationStore,
      langyConversationTurnProjectionStore: options.langyConversationTurnProjectionStore,
      langyPullRequestStore: options.langyPullRequestStore,
      langyMessageProjectionStore: options.langyMessageProjectionStore,
      langyAnalyticsEventProjectionStore: options.langyAnalyticsEventProjectionStore,
      ...(options.retention === undefined ? {} : { retention: options.retention }),
      langyProcessPorts: effectPorts,
      subscribers: [
        livenessSubscriber,
        broadcastSubscriber,
        admissionLifecycleSubscriber,
        guidedOnboardingTurnFailedSubscriber,
        firstMessageSeenSubscriber,
        localConnectTurnSubscriber,
        webPushSubscriber,
      ],
    });
  }

  connectCommands(commands: RedisLangyConversationRuntimeRepository): void {
    this.recordHandoff.resolve(({ projectId, conversationId, turnId, token }) =>
      commands.recordTurnHandoff({
        tenantId: projectId,
        occurredAt: nowInstant().epochMilliseconds,
        conversationId,
        turnId,
        token,
      }),
    );
    this.failTurn.resolve((args) =>
      commands.failAgentResponse({
        tenantId: args.projectId,
        occurredAt: nowInstant().epochMilliseconds,
        conversationId: args.conversationId,
        turnId: args.turnId,
        error: args.error,
      }),
    );
    this.saveTitle.resolve((args) =>
      commands.generateConversationTitle({
        tenantId: args.projectId,
        occurredAt: nowInstant().epochMilliseconds,
        conversationId: args.conversationId,
        turnId: args.turnId,
        title: args.title,
        source: "auto",
        model: args.model,
      }),
    );
  }
}
