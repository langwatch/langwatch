import type { ModelProviderRepositories } from "../model-provider.repositories.ts";
import { MemoryModelCostRepository } from "./memory.model-cost.repository.ts";
import { MemoryModelDefaultRepository } from "./memory.model-default.repository.ts";
import { MemoryModelProviderCodexSignInRepository } from "./memory.model-provider-codex-sign-in.repository.ts";
import { MemoryModelProviderRateLimitRepository } from "./memory.model-provider-rate-limit.repository.ts";
import { MemoryModelProviderServedModelsRepository } from "./memory.model-provider-served-models.repository.ts";
import { MemoryModelProviderDatabase } from "./memory.model-provider.database.ts";
import { MemoryModelProviderRepository } from "./memory.model-provider.repository.ts";
import { MemoryPrivateModelEndpointRepository } from "./memory.private-model-endpoint.repository.ts";

/**
 * The twins over one store. No credential codec: nothing is encoded on
 * the way in, so a test reads back exactly the credential it wrote.
 */
export class MemoryModelProviderRepositories {
  static readonly requires = [] as const;

  static create(): ModelProviderRepositories {
    const database = MemoryModelProviderDatabase.create();

    return {
      providers: MemoryModelProviderRepository.create({ database }),
      defaults: MemoryModelDefaultRepository.create({ database }),
      costs: MemoryModelCostRepository.create({ database }),
      rateLimits: MemoryModelProviderRateLimitRepository.create(),
      codexSignIns: MemoryModelProviderCodexSignInRepository.create(),
      servedModels: MemoryModelProviderServedModelsRepository.create(),
      privateEndpoints: MemoryPrivateModelEndpointRepository.create(),
    };
  }
}
