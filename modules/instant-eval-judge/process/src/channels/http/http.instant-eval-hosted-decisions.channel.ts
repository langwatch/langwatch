import {
  instantEvalSkipped,
  isInstantEvalGeminiDecisionsModel,
  type InstantEvalDecisionWire,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";
import type { Dispatcher } from "undici";

import { INSTANT_EVAL_OPENAI_EU_ORIGIN } from "../../rules/instant-eval-eu-endpoint.rules.ts";
import type { InstantEvalGatewayKeyUse } from "../../rules/instant-eval-gateway-key.rules.ts";
import type {
  InstantEvalDecisionModelAnswer,
  InstantEvalDecisionModelChannel,
} from "../instant-eval-decision-model.channel.ts";
import type {
  InstantEvalHostedDecisionsChannel,
  InstantEvalHostedDecisionsRequest,
} from "../instant-eval-hosted-decisions.channel.ts";
import { untilAborted } from "../instant-eval-late-answer.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "./http.instant-eval-decision-model.channel.ts";

const LANGWATCH_MODEL_PREFIX = "langwatch/";

/**
 * The own decision model channel, held with LangWatch's key and its billed tokens kept. One send
 * per call, never a retry: the router takes one limiter permit per call, so a retry here would
 * send past its pacing on the shared key exactly while the provider is overloaded.
 */
export class HttpInstantEvalHostedDecisionsChannel implements InstantEvalHostedDecisionsChannel {
  private constructor(
    private readonly decisionModels: InstantEvalDecisionModelChannel,
    private readonly route: {
      apiKey: string;
      endpoint: string;
      geminiEndpoint: string | undefined;
      systemOneEndpoint: string | undefined;
      isViaGateway: boolean;
    },
    private readonly gatewayGuard: (() => Promise<boolean>) | undefined,
  ) {}

  /** `dispatcher` is a suite's stand-in for the socket; undici's global pool otherwise. */
  static create({
    apiKey,
    dispatcher,
    gatewayBaseUrl,
    gatewayGuard,
    gatewayKeyUse,
    logger,
    openAiOrigin = INSTANT_EVAL_OPENAI_EU_ORIGIN,
  }: {
    apiKey: string;
    dispatcher?: Dispatcher;
    /** Set, the call goes to the gateway's decision surfaces with its virtual key. */
    gatewayBaseUrl?: string;
    /** Asked before each gateway send; false skips the leg. */
    gatewayGuard?: () => Promise<boolean>;
    /** Names the key in the log of a refusal; absent, the key of every check. */
    gatewayKeyUse?: InstantEvalGatewayKeyUse;
    logger?: Pick<Logger, "warn" | "error">;
    /** Where the call goes off the gateway; OpenAI's EU host unless an operator names one. */
    openAiOrigin?: string;
  }): HttpInstantEvalHostedDecisionsChannel {
    const decisionModels = HttpInstantEvalDecisionModelChannel.create({
      maxAttempts: 1,
      ...(logger ? { logger } : {}),
      ...(gatewayKeyUse ? { gatewayKeyUse } : {}),
      ...(dispatcher ? { dispatcher } : {}),
    });
    const origin = gatewayBaseUrl?.replace(/\/+$/, "");
    const endpoint = origin ? `${origin}/v1/decisions` : `${openAiOrigin}/v1/decisions`;
    const geminiEndpoint = origin ? `${origin}/v1beta/decisions` : undefined;
    const systemOneEndpoint = origin ? `${origin}/v1/systemone` : undefined;
    return new HttpInstantEvalHostedDecisionsChannel(
      decisionModels,
      {
        apiKey,
        endpoint,
        geminiEndpoint,
        systemOneEndpoint,
        isViaGateway: Boolean(gatewayBaseUrl),
      },
      gatewayGuard,
    );
  }

  async classify(
    { text, questions, model, isSystemOne, stop, onSent }: InstantEvalHostedDecisionsRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalDecisionModelAnswer> {
    const waitEnd = stop ?? signal;
    if (this.gatewayGuard) {
      const answer = this.gatewayGuard();
      const isOpen = await (waitEnd ? untilAborted({ answer, signal: waitEnd }) : answer);
      if (!isOpen) return instantEvalSkipped("classifier_provider_unavailable");
    }
    waitEnd?.throwIfAborted();
    // A LangWatch model would loop back into the gateway's models door; the table names none.
    if (model.startsWith(LANGWATCH_MODEL_PREFIX)) {
      return instantEvalSkipped("classifier_not_configured");
    }
    const surface = this.surfaceOf({ model, isSystemOne: isSystemOne === true });
    if (!surface.endpoint) return instantEvalSkipped("classifier_not_configured");
    const { label, wire, endpoint, authHeader } = surface;
    return this.decisionModels.classify(
      {
        text,
        questions,
        isBilledToLangWatch: true,
        ...(onSent ? { onSent } : {}),
        decisionModel: {
          model: `${label}:${model}`,
          wire,
          providerModel: model,
          endpoint,
          ...(authHeader ? { authHeader } : {}),
          apiKey: this.route.apiKey,
          // The gateway applies its own limits, so a refusal is read as the gateway's.
          ...(this.route.isViaGateway ? { meteredBy: "gateway" as const } : {}),
        },
      },
      ...(signal ? [signal] : []),
    );
  }

  /** The model's surface; System One and Gemini models have none without the gateway. */
  private surfaceOf({ model, isSystemOne }: { model: string; isSystemOne: boolean }): Readonly<{
    label: string;
    wire: InstantEvalDecisionWire;
    endpoint: string | undefined;
    authHeader?: "goog_api_key";
  }> {
    const { endpoint, geminiEndpoint, systemOneEndpoint } = this.route;
    if (isSystemOne) return { label: "systemone", wire: "jev", endpoint: systemOneEndpoint };
    if (!isInstantEvalGeminiDecisionsModel(model)) {
      return { label: "openai/decisions", wire: "openai_decisions", endpoint };
    }
    return {
      label: "gemini/decisions",
      wire: "gemini_decisions",
      endpoint: geminiEndpoint,
      authHeader: "goog_api_key",
    };
  }
}
