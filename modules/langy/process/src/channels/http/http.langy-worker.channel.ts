import { createLogger } from "@langwatch/observability";
import { context, propagation, trace } from "@opentelemetry/api";
import { getLangWatchTracer } from "langwatch";
import { z } from "zod";

import {
  LANGY_AGENT_DISPATCH_TIMEOUT_MS,
  LangyWorker,
  type LangyTurnHolder,
  type LangyDispatchOutcome,
  type LangyWorkerCancelInput,
  type LangyWorkerDispatchInput,
  type LangyWorkerProbeInput,
  type LangyWorkerTurnState,
  type LangyWorkerTurnStateInput,
  type LangyWorkerWarmInput,
  type LangyWorkerMetrics,
} from "../langy-worker.channel.ts";

const AGENT_WARM_TIMEOUT_MS = 3_000;
const AGENT_PROBE_TIMEOUT_MS = 1_000;
const AGENT_CANCEL_TIMEOUT_MS = 3_000;
const AGENT_TURN_STATE_TIMEOUT_MS = 3_000;

const probeResponseSchema = z.object({
  alive: z.boolean().optional(),
});

const turnStateResponseSchema = z.object({
  state: z.enum(["held", "undelivered", "unknown"]).catch("unknown"),
});

export const AGENT_DISPATCH_TIMEOUT_MS = LANGY_AGENT_DISPATCH_TIMEOUT_MS;

type LangyWorkerHttpConfig = {
  agentUrl: string;
  internalSecret: string;
};

type LangyWorkerChannelConfig = LangyWorkerHttpConfig & {
  metrics: LangyWorkerMetrics;
};

function headers(internalSecret: string): Record<string, string> {
  const result: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${internalSecret}`,
  };
  propagation.inject(context.active(), result);
  return result;
}

function dispatchOutcome(response: Response): LangyDispatchOutcome {
  if (response.status === 202 || response.ok) {
    return "accepted";
  }

  if (response.status === 409) {
    return "busy";
  }

  if (response.status === 428) {
    return "credentialsRequired";
  }

  if (response.status === 400 || response.status === 422) {
    return "rejected";
  }

  return "unavailable";
}

/** HTTP adapter for the process-owned Langy worker manager. */
export class HttpLangyWorkerChannel extends LangyWorker implements LangyTurnHolder {
  static create(config: LangyWorkerChannelConfig): HttpLangyWorkerChannel {
    return new HttpLangyWorkerChannel(config);
  }

  private readonly agentUrl: string;
  private readonly internalSecret: string;
  private readonly metrics: LangyWorkerMetrics;
  private readonly logger = createLogger("langwatch:langy:worker");
  private readonly tracer = getLangWatchTracer("langwatch.langy.chat");

  private constructor(config: LangyWorkerChannelConfig) {
    super();
    this.agentUrl = config.agentUrl;
    this.internalSecret = config.internalSecret;
    this.metrics = config.metrics;
  }

  async probe({
    projectId,
    actorUserId,
    conversationId,
    model,
    hasGithubAuth,
    githubRepoScopeKey,
    egressAllowlist,
    mirrorTier,
    harness,
    disabledSkillIds,
    llmVirtualKeyHash,
    langwatchKeyRole,
    startedByApiKeyId,
  }: LangyWorkerProbeInput): Promise<boolean> {
    try {
      const response = await fetch(`${this.agentUrl}/worker/probe`, {
        method: "POST",
        headers: headers(this.internalSecret),
        body: JSON.stringify({
          projectId,
          actorUserId,
          conversationId,
          ...(model ? { model } : {}),
          hasGithubAuth,
          ...(githubRepoScopeKey ? { githubRepoScopeKey } : {}),
          ...(egressAllowlist?.length ? { egressAllowlist } : {}),
          ...(mirrorTier ? { mirrorTier } : {}),
          ...(harness ? { harness } : {}),
          ...(disabledSkillIds?.length ? { disabledSkillIds } : {}),
          ...(llmVirtualKeyHash ? { llmVirtualKeyHash } : {}),
          ...(langwatchKeyRole ? { langwatchKeyRole } : {}),
          ...(startedByApiKeyId ? { startedByApiKeyId } : {}),
        }),
        signal: AbortSignal.timeout(AGENT_PROBE_TIMEOUT_MS),
      });
      if (!response.ok) {
        return false;
      }

      const body = probeResponseSchema.parse(await response.json());
      const alive = body.alive === true;
      trace.getActiveSpan()?.setAttribute("langy.probe.hit", alive);
      return alive;
    } catch (error) {
      this.logger.debug(
        { error, conversationId },
        "langy worker probe failed — minting a session key as if cold",
      );
      return false;
    }
  }

  async warm({
    projectId,
    actorUserId,
    conversationId,
    credentials,
    modelOverride,
  }: LangyWorkerWarmInput): Promise<void> {
    await this.tracer.withActiveSpan(
      "langy.chat.warm_worker",
      {
        attributes: {
          "tenant.id": projectId,
          "user.id": actorUserId,
          "langy.conversation.id": conversationId,
        },
      },
      async () => {
        try {
          const response = await fetch(`${this.agentUrl}/warm`, {
            method: "POST",
            headers: headers(this.internalSecret),
            body: JSON.stringify({
              projectId,
              actorUserId,
              conversationId,
              credentials,
              ...(modelOverride ? { modelOverride } : {}),
            }),
            signal: AbortSignal.timeout(AGENT_WARM_TIMEOUT_MS),
          });
          void response.body?.cancel();
        } catch (error) {
          this.logger.debug({ error, conversationId }, "langy worker warm failed — cold-starting");
        }
      },
    );
  }

  async dispatch({
    intent,
    conversationId,
    turnId,
    projectId,
    userId,
    runToken,
    prompt,
    system,
    historySeed,
    credentials,
    modelOverride,
    resumeToken,
    images,
  }: LangyWorkerDispatchInput): Promise<LangyDispatchOutcome> {
    return this.tracer.withActiveSpan(
      "langy.chat.dispatch_turn",
      {
        attributes: {
          "tenant.id": projectId,
          "user.id": userId,
          "langy.conversation.id": conversationId,
          "langy.turn.id": turnId,
          "langy.worker.intent": intent,
        },
      },
      async (span): Promise<LangyDispatchOutcome> => {
        try {
          const response = await fetch(`${this.agentUrl}/worker/${intent}`, {
            method: "POST",
            headers: headers(this.internalSecret),
            body: JSON.stringify({
              conversationId,
              turnId,
              projectId,
              userId,
              runToken,
              prompt,
              system,
              ...(historySeed ? { historySeed } : {}),
              credentials,
              ...(modelOverride ? { modelOverride } : {}),
              ...(resumeToken ? { resumeToken } : {}),
              ...(images?.length ? { images } : {}),
            }),
            signal: AbortSignal.timeout(AGENT_DISPATCH_TIMEOUT_MS),
          });
          void response.body?.cancel();
          const outcome = dispatchOutcome(response);
          span.setAttribute("langy.dispatch.outcome", outcome);
          this.metrics.recordDispatch({ outcome });
          return outcome;
        } catch (error) {
          this.logger.warn(
            { error, conversationId, turnId },
            "langy worker dispatch failed — leaving the turn to the liveness subscriber",
          );
          span.setAttribute("langy.dispatch.outcome", "error");
          this.metrics.recordDispatch({ outcome: "error" });
          return "unavailable";
        }
      },
    );
  }

  async cancel({ conversationId, turnId, projectId }: LangyWorkerCancelInput): Promise<void> {
    await this.tracer.withActiveSpan(
      "langy.chat.cancel_turn",
      {
        attributes: {
          "tenant.id": projectId,
          "langy.conversation.id": conversationId,
          "langy.turn.id": turnId,
        },
      },
      async () => {
        try {
          const response = await fetch(`${this.agentUrl}/worker/cancel`, {
            method: "POST",
            headers: headers(this.internalSecret),
            body: JSON.stringify({ conversationId, turnId, projectId }),
            signal: AbortSignal.timeout(AGENT_CANCEL_TIMEOUT_MS),
          });
          void response.body?.cancel();
        } catch (error) {
          this.logger.debug(
            { error, conversationId, turnId },
            "langy worker cancel failed — the turn is already stopped on record",
          );
        }
      },
    );
  }

  async turnState({
    conversationId,
    turnId,
    projectId,
  }: LangyWorkerTurnStateInput): Promise<LangyWorkerTurnState> {
    try {
      const response = await fetch(`${this.agentUrl}/worker/turn-state`, {
        method: "POST",
        headers: headers(this.internalSecret),
        body: JSON.stringify({ conversationId, turnId, projectId }),
        signal: AbortSignal.timeout(AGENT_TURN_STATE_TIMEOUT_MS),
      });
      if (!response.ok) {
        void response.body?.cancel();
        return "unknown";
      }
      return turnStateResponseSchema.parse(await response.json()).state;
    } catch (error) {
      this.logger.warn(
        { error, conversationId, turnId },
        "langy worker turn-state check failed; treating the turn as unknown",
      );
      return "unknown";
    }
  }
}
