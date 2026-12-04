import {
  findPlatformFeature,
  findModelProviderDefinition,
  PLATFORM_ROLE_MODELS,
  translateModelIdForLitellm,
  type ModelProviderPlatformGeneration,
  type ModelProviderPlatformGenerationInput,
} from "@langwatch/model-provider-contract";
import { generateObject } from "ai";

import type { ModelProviderRateLimitRepository } from "../repositories/model-provider-rate-limit.repository.ts";
import { handleForParameters } from "../rules/execution-handle.rules.ts";
import type { PlatformProviderChainService } from "./platform-provider-chain.service.ts";

const HOUR_SECONDS = 60 * 60;

/**
 * Platform features' model calls (ADR-219 decision 6): the role's platform model on the
 * platform's own key, through the same execution proxy every project call takes, counted
 * against the feature's hourly cap before the call is made.
 */
export class PlatformStructuredGenerationService {
  static create(input: {
    platformChain: PlatformProviderChainService;
    /** The install-wide provider settings: a platform call reads its base URL here. */
    environment: Readonly<Record<string, string | undefined>>;
    executionProxyBaseUrl: string;
    nlpInternalSecret: string | undefined;
    limiter: ModelProviderRateLimitRepository;
  }): PlatformStructuredGenerationService {
    return new PlatformStructuredGenerationService(input);
  }

  private constructor(
    private readonly options: Parameters<typeof PlatformStructuredGenerationService.create>[0],
  ) {}

  async generate(
    input: ModelProviderPlatformGenerationInput,
  ): Promise<ModelProviderPlatformGeneration> {
    const feature = findPlatformFeature(input.featureKey);
    if (!feature) throw new Error(`"${input.featureKey}" is not a platform feature`);
    const model = PLATFORM_ROLE_MODELS[feature.role];
    const providerKey = model.slice(0, model.indexOf("/"));
    const entry = this.options.platformChain
      .chain()
      .find((candidate) => candidate.provider === providerKey);
    if (!entry) return { outcome: "unavailable" };

    const window = await this.options.limiter.consume({
      key: `platform-feature:${feature.key}`,
      windowSeconds: HOUR_SECONDS,
      max: feature.callsPerHour,
    });
    if (!window.allowed) return { outcome: "capped" };

    const result = await generateObject({
      model: handleForParameters({
        providerKey,
        model,
        parameters: this.#parameters({ providerKey, model, apiKey: entry.credential }),
        executionProxyBaseUrl: this.options.executionProxyBaseUrl,
        internalSecret: this.options.nlpInternalSecret,
        structuredOutputs: true,
      }),
      schema: input.schema,
      system: input.system,
      prompt: input.prompt,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(input.timeoutMs),
    });
    return { outcome: "answered", object: input.schema.parse(result.object), model };
  }

  /** The proxy's parameters for the platform row: the key, and the deployment's base URL if set. */
  #parameters({
    providerKey,
    model,
    apiKey,
  }: {
    providerKey: string;
    model: string;
    apiKey: string;
  }): Record<string, string> {
    const parameters: Record<string, string> = {
      model: translateModelIdForLitellm(model),
      api_key: apiKey,
    };
    const endpointKey = findModelProviderDefinition(providerKey)?.endpointKey;
    const endpoint = endpointKey ? this.options.environment[endpointKey]?.trim() : undefined;
    if (endpoint) {
      parameters.api_base =
        providerKey === "anthropic" ? endpoint.replace(/\/v1\/?$/, "") : endpoint;
    }
    return parameters;
  }
}
