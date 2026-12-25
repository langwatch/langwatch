import type { ModelCostRepository } from "./model-cost.repository.ts";
import type { ModelDefaultRepository } from "./model-default.repository.ts";
import type { ModelProviderCodexSignInRepository } from "./model-provider-codex-sign-in.repository.ts";
import type { ModelProviderRateLimitRepository } from "./model-provider-rate-limit.repository.ts";
import type { ModelProviderServedModelsRepository } from "./model-provider-served-models.repository.ts";
import type { ModelProviderRepository } from "./model-provider.repository.ts";
import type { PrivateModelEndpointRepository } from "./private-model-endpoint.repository.ts";

/**
 * The stores this module owns. Chosen once, at boot, by the registry
 * beside this file; nothing below the app names a backend.
 */
export interface ModelProviderRepositories {
  readonly providers: ModelProviderRepository;
  readonly defaults: ModelDefaultRepository;
  readonly costs: ModelCostRepository;
  /** The fixed windows a connection test is metered in. */
  readonly rateLimits: ModelProviderRateLimitRepository;
  /** Each project's one live Codex device sign-in (ADR-002). */
  readonly codexSignIns: ModelProviderCodexSignInRepository;
  /** The cached answers of providers' own model lists, shared by every replica. */
  readonly servedModels: ModelProviderServedModelsRepository;
  /** Private endpoints staff register and the hostnames organizations bind (ADR-203). */
  readonly privateEndpoints: PrivateModelEndpointRepository;
}
