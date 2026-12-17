import {
  type InstantEvalJudgement,
  instantEvalSkipped,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";
import type { Dispatcher } from "undici";

import type { InstantEvalDecisionModelChannel } from "../instant-eval-decision-model.channel.ts";
import type {
  InstantEvalHostedDecisionsChannel,
  InstantEvalHostedDecisionsRequest,
} from "../instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "./http.instant-eval-decision-model.channel.ts";

const DECISIONS_ENDPOINT = "https://api.openai.com/v1/decisions";
const LANGWATCH_MODEL_PREFIX = "langwatch/";

/**
 * The own decision model channel, held with LangWatch's key and its billed tokens kept. One send
 * per call, never a retry: the router takes one limiter permit per call, so a retry here would
 * send past its pacing on the shared key exactly while the provider is overloaded.
 */
export class HttpInstantEvalHostedDecisionsChannel implements InstantEvalHostedDecisionsChannel {
  private constructor(
    private readonly decisionModels: InstantEvalDecisionModelChannel,
    private readonly route: { apiKey: string; endpoint: string; isViaGateway: boolean },
    private readonly gatewayGuard: (() => Promise<boolean>) | undefined,
  ) {}

  /** `dispatcher` is a suite's stand-in for the socket; undici's global pool otherwise. */
  static create({
    apiKey,
    dispatcher,
    gatewayBaseUrl,
    gatewayGuard,
    logger,
  }: {
    apiKey: string;
    dispatcher?: Dispatcher;
    /** Set, the call goes to the gateway's `/v1/decisions` with its virtual key. */
    gatewayBaseUrl?: string;
    /** Asked before each gateway send; false skips the leg. */
    gatewayGuard?: () => Promise<boolean>;
    logger?: Pick<Logger, "warn" | "error">;
  }): HttpInstantEvalHostedDecisionsChannel {
    const decisionModels = HttpInstantEvalDecisionModelChannel.create({
      maxAttempts: 1,
      ...(logger ? { logger } : {}),
      ...(dispatcher ? { dispatcher } : {}),
    });
    const endpoint = gatewayBaseUrl
      ? `${gatewayBaseUrl.replace(/\/+$/, "")}/v1/decisions`
      : DECISIONS_ENDPOINT;
    return new HttpInstantEvalHostedDecisionsChannel(
      decisionModels,
      {
        apiKey,
        endpoint,
        isViaGateway: Boolean(gatewayBaseUrl),
      },
      gatewayGuard,
    );
  }

  async classify(
    { text, questions, model }: InstantEvalHostedDecisionsRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement> {
    if (this.gatewayGuard && !(await this.gatewayGuard())) {
      return instantEvalSkipped("classifier_provider_unavailable");
    }
    // A LangWatch model would loop back into the gateway's models door; the table names none.
    if (model.startsWith(LANGWATCH_MODEL_PREFIX)) {
      return instantEvalSkipped("classifier_not_configured");
    }
    return this.decisionModels.classify(
      {
        text,
        questions,
        isBilledToLangWatch: true,
        decisionModel: {
          model: `openai/decisions:${model}`,
          wire: "openai_decisions",
          providerModel: model,
          endpoint: this.route.endpoint,
          apiKey: this.route.apiKey,
          // The gateway applies its own limits, so a refusal is read as the gateway's.
          ...(this.route.isViaGateway ? { meteredBy: "gateway" as const } : {}),
        },
      },
      ...(signal ? [signal] : []),
    );
  }
}
