import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
/**
 * Writes the usage of every platform call on stored credentials to the gateway spend ledger
 * (ADR-193). A throw never fails the generation: the usage goes to the worker, which retries it
 * until it lands or ends dead in the outbox. Spec: specs/model-provider-platform-spend.feature
 */
import { generate } from "@langwatch/ksuid";
import type { ModelCostRate } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { type LanguageModelMiddleware, wrapLanguageModel } from "ai";

import type { ModelProviderSpend } from "../channels/model-provider.channels.ts";
import { projectPriceOf } from "../rules/project-price.rules.ts";
import {
  type MeterableModel,
  type ProviderCallUsage,
  type ProviderStreamPart,
  isBilledUsage,
  vercelSpendUsageOf,
} from "../rules/vercel-provider-usage.rules.ts";

const defaultLogger = createLogger("langwatch:model-provider:usage-metering");

/** The module's own durable hand-off: a command the worker retries through the outbox. */
export interface PlatformUsageHandOff {
  requestWrite(input: { entry: GatewayProviderUsage }): Promise<void>;
}

const NOT_WRITTEN = "platform call usage not written to the ledger";
/** How long a call waits on its hand-off before it answers anyway; a late send still lands once. */
const HAND_OFF_TIMEOUT_MS = 5_000;

/** The ledger's request type for calls LangWatch features make through the execution proxy. */
const PLATFORM_REQUEST_TYPE = "platform";

export type MeteredCall = Readonly<{
  projectId: string;
  /** The registry model id, provider prefixed. */
  model: string;
  modelProviderId: string;
  /** What asked for the call, kept in the request id for reading the ledger. */
  featureKey: string;
  /** The online evaluation the call is made for (ADR-275). */
  onlineEvaluation?: GatewayProviderUsage["onlineEvaluation"];
  /** The project's cost rules read for the call; set only on the customer's own account. */
  projectRates?: readonly ModelCostRate[] | undefined;
}>;

export class ModelProviderUsageMeteringService {
  static create(input: {
    spend: ModelProviderSpend | undefined;
    handOff: PlatformUsageHandOff;
    logger?: Logger;
    handOffTimeoutMs?: number;
  }): ModelProviderUsageMeteringService {
    return new ModelProviderUsageMeteringService({
      spend: input.spend,
      handOff: input.handOff,
      logger: input.logger ?? defaultLogger,
      handOffTimeoutMs: input.handOffTimeoutMs ?? HAND_OFF_TIMEOUT_MS,
    });
  }

  private readonly spend: ModelProviderSpend | undefined;
  private readonly handOff: PlatformUsageHandOff;
  private readonly logger: Logger;
  private readonly handOffTimeoutMs: number;

  private constructor(deps: {
    spend: ModelProviderSpend | undefined;
    handOff: PlatformUsageHandOff;
    logger: Logger;
    handOffTimeoutMs: number;
  }) {
    this.spend = deps.spend;
    this.handOff = deps.handOff;
    this.logger = deps.logger;
    this.handOffTimeoutMs = deps.handOffTimeoutMs;
  }

  /** The worker's retry of one handed-off usage: a throw is retried by the outbox. */
  async writeHandedOff({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    if (!this.spend) {
      this.logger.error({ ...entry, status: "unavailable" }, NOT_WRITTEN);
      return;
    }
    const { status } = await this.spend.recordProviderUsage(entry);
    if (status !== "recorded") this.logger.error({ ...entry, status }, NOT_WRITTEN);
  }

  /** The same model, writing each answered call's usage to the ledger. */
  metered(model: MeterableModel, call: MeteredCall): MeterableModel {
    if (!this.spend) return model;
    return wrapLanguageModel({ model, middleware: this.middleware(call) });
  }

  private middleware(call: MeteredCall): LanguageModelMiddleware {
    return {
      specificationVersion: "v3",
      wrapGenerate: async ({ doGenerate }) => {
        const startedAt = performance.now();
        const result = await doGenerate();
        await this.record({
          call,
          usage: result.usage,
          responseId: result.response?.id,
          responseBody: result.response?.body,
          startedAt,
        });
        return result;
      },
      wrapStream: async ({ doStream }) => {
        const startedAt = performance.now();
        const result = await doStream();
        let responseId: string | undefined;
        let usage: ProviderCallUsage | undefined;
        const observe = new TransformStream<ProviderStreamPart, ProviderStreamPart>({
          transform: (part, controller) => {
            if (part.type === "response-metadata" && part.id) responseId = part.id;
            if (part.type === "finish") usage = part.usage;
            controller.enqueue(part);
          },
          flush: () => this.record({ call, usage, responseId, startedAt }),
        });
        return { ...result, stream: result.stream.pipeThrough(observe) };
      },
    };
  }

  private async record({
    call,
    usage,
    responseId,
    responseBody,
    startedAt,
  }: {
    call: MeteredCall;
    usage: ProviderCallUsage | undefined;
    responseId: string | undefined;
    responseBody?: unknown;
    startedAt: number;
  }): Promise<void> {
    const quantities = vercelSpendUsageOf({ usage, responseBody });
    await this.write({ call, quantities, responseId, startedAt });
  }

  /** One answered embeddings call: its input tokens, written as a chat call's are. */
  async recordEmbeddings({
    call,
    tokens,
    startedAt,
  }: {
    call: MeteredCall;
    tokens: number;
    startedAt: number;
  }): Promise<void> {
    const quantities = { ...vercelSpendUsageOf({ usage: undefined }), input_tokens: tokens };
    await this.write({ call, quantities, responseId: undefined, startedAt });
  }

  private async write({
    call,
    quantities,
    responseId,
    startedAt,
  }: {
    call: MeteredCall;
    quantities: ReturnType<typeof vercelSpendUsageOf>;
    responseId: string | undefined;
    startedAt: number;
  }): Promise<void> {
    if (!isBilledUsage(quantities) || !this.spend) return;
    const key = responseId ?? generate("platformcall").toString();
    const projectPrice = call.projectRates
      ? projectPriceOf({ model: call.model, quantities, projectRates: call.projectRates })
      : undefined;
    const entry = {
      requestId: `${PLATFORM_REQUEST_TYPE}:${call.featureKey}:${key}`,
      projectId: call.projectId,
      model: call.model,
      ...(call.modelProviderId ? { modelProviderId: call.modelProviderId } : {}),
      requestType: PLATFORM_REQUEST_TYPE,
      usage: quantities,
      durationMs: performance.now() - startedAt,
      occurredAt: nowInstant().epochMilliseconds,
      ...(call.onlineEvaluation ? { onlineEvaluation: call.onlineEvaluation } : {}),
      ...(projectPrice ? { projectPrice } : {}),
    };
    try {
      const { status } = await this.spend.recordProviderUsage(entry);
      // No spend pipeline, or a project with no team to bill: no retry can change either.
      if (status !== "recorded") this.logger.error({ ...entry, status }, NOT_WRITTEN);
    } catch (error) {
      await this.retryLater({ entry, error });
    }
  }

  /** Hands a failed write to the worker; only a hand-off that fails too is logged and left. */
  private async retryLater({
    entry,
    error,
  }: {
    entry: GatewayProviderUsage;
    error: unknown;
  }): Promise<void> {
    try {
      await withinMs({ work: this.handOff.requestWrite({ entry }), ms: this.handOffTimeoutMs });
      this.logger.warn({ ...entry, error }, "platform call usage handed to the worker to retry");
    } catch (handOffError) {
      this.logger.error({ ...entry, error, reason: handOffError }, NOT_WRITTEN);
    }
  }
}

/** The work's answer, or a refusal once `ms` pass; the work itself carries on. */
function withinMs({ work, ms }: { work: Promise<void>; ms: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the hand-off did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
