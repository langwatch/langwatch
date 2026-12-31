/**
 * Version token for GET config/:vk_id: VirtualKey.revision covers the key;
 * a provider digest covers the dispatch chain the revision never reaches.
 * Moves on any write, even bypassing the service; budgets/cache excluded.
 */
import { createHash } from "node:crypto";

import type {
  GatewayConnectUpstream,
  VirtualKeyWithScopes,
  ModelProvider,
} from "@langwatch/gateway-contract";
import {
  apiKeyHeaderValue,
  bareModelIdOf,
  DEFAULT_AZURE_GATEWAY_API_VERSION,
  getModelsForProvider,
  toLegacyCompatibleCustomModels,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import type { GatewayScopeResolutionRepository } from "../repositories/gateway-scope-resolution.repository.ts";
import type {
  GatewayModelProviderCredentials,
  GatewayConfigAssembly,
} from "../rules/gateway-config-wire.rules.ts";
import {
  GatewayScopeResolutionService,
  type GatewayPlatformProviders,
} from "./gateway-scope-resolution.service.ts";

const logger = createLogger("langwatch:gateway:config-assembly");

/** The reserved names a routing policy may give a meaning to. */
export const MODEL_TIERS = ["complex", "reasoning", "fast"] as const;

/** Providers whose whole credential is one API key, and the stored field that holds it. */
const API_KEY_ONLY_FIELDS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  doubleword: "DOUBLEWORD_API_KEY",
  groq: "GROQ_API_KEY",
  mistral: "MISTRAL_API_KEY",
  cloudflare: "CLOUDFLARE_API_KEY",
};

/** Providers whose catalogue models a key serves undeclared; the contract maps their vendors. */
const HOSTED_CATALOG_PROVIDERS = [
  "openai",
  "anthropic",
  "gemini",
  "deepseek",
  "doubleword",
  "xai",
  "mistral",
  "voyage",
] as const;

const hostedCatalogByProvider = buildHostedCatalog();

function buildHostedCatalog(): Record<string, string[]> {
  return Object.fromEntries(
    HOSTED_CATALOG_PROVIDERS.map((provider) => [
      provider,
      [
        ...new Set(
          getModelsForProvider(provider)
            .map((model) => bareModelIdOf(model.id))
            .filter((id) => id.length > 0),
        ),
      ],
    ]),
  );
}

export class GatewayConfigAssemblyService implements GatewayConfigAssembly {
  private constructor(private readonly scopeResolution: GatewayScopeResolutionService) {}

  static create(input: {
    repository: GatewayScopeResolutionRepository;
    platformProviders: GatewayPlatformProviders;
    projects: Pick<ProjectApi, "listNamesByIds">;
  }): GatewayConfigAssemblyService {
    return new GatewayConfigAssemblyService(
      GatewayScopeResolutionService.create({
        repository: input.repository,
        platformProviders: input.platformProviders,
        projects: input.projects,
      }),
    );
  }

  async versionToken(
    virtualKey: VirtualKeyWithScopes,
    connectUpstream?: GatewayConnectUpstream,
  ): Promise<string> {
    const providers = await this.scopeResolution.eligibleModelProvidersForVk(virtualKey);

    // Order is part of the answer: `providers[]` is the fallback chain, so two
    // identical sets in a different order are two different bundles. The array
    // comes back in dispatch order, and it is digested as it comes.
    const digest = createHash("sha256")
      .update(
        // The hosted slot is synthesized, not a row the resolver sees, so it is digested beside.
        JSON.stringify(connectUpstream ? [providers, connectUpstream] : providers, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
      )
      .digest("hex")
      .slice(0, 16);

    return `${virtualKey.revision}.${digest}`;
  }

  /**
   * Reserved-tier fallthrough only — extending it to unrecognized models would silently resolve
   * a typo instead of rejecting it. A tier with no explicit target and no default model stays an
   * unknown name.
   */
  withTierFallthrough({
    aliases,
    defaultModel,
  }: {
    aliases: Record<string, string>;
    defaultModel: string | null;
  }): Record<string, string> {
    if (!defaultModel) return aliases;
    const withTiers = { ...aliases };
    for (const tier of MODEL_TIERS) {
      if (!withTiers[tier]) withTiers[tier] = defaultModel;
    }
    return withTiers;
  }

  findDeclaredModelsForProvider(mp: {
    provider: string;
    customModels: unknown;
    customEmbeddingsModels: unknown;
  }): string[] {
    const declared = new Set<string>();

    const chat = toLegacyCompatibleCustomModels(mp.customModels, "chat");
    const embeddings = toLegacyCompatibleCustomModels(mp.customEmbeddingsModels, "embedding");
    for (const entry of [...chat.entries, ...embeddings.entries]) {
      if (entry.modelId) declared.add(entry.modelId);
    }
    const rejected = [...chat.rejected, ...embeddings.rejected];
    if (rejected.length > 0) {
      logger.warn(
        { provider: mp.provider, rejected: rejected.map((entry) => entry.name) },
        "dropped unroutable custom model entries that failed the strict parse",
      );
    }
    for (const id of hostedCatalogByProvider[mp.provider] ?? []) {
      declared.add(id);
    }

    return [...declared].toSorted();
  }

  buildCredentials(
    mp: ModelProvider,
    credentials: GatewayModelProviderCredentials,
  ): Record<string, unknown> {
    const provider = mp.provider;
    const customKeys = credentials.readCustomKeys(mp.customKeys);
    const pick = (k: string): string =>
      typeof customKeys[k] === "string" ? (customKeys[k] as string) : "";

    const apiKeyField = Object.hasOwn(API_KEY_ONLY_FIELDS, provider)
      ? API_KEY_ONLY_FIELDS[provider]
      : undefined;
    if (apiKeyField) return { api_key: pick(apiKeyField) };

    switch (provider) {
      case "azure": {
        return azureCredentials(pick, mp.extraHeaders);
      }
      case "bedrock": {
        return bedrockCredentials(pick);
      }
      case "vertex_ai":
      case "vertex": {
        return {
          project_id: pick("VERTEXAI_PROJECT") || pick("GOOGLE_PROJECT_ID"),
          project_number: pick("VERTEXAI_PROJECT_NUMBER"),
          region: pick("VERTEXAI_LOCATION") || pick("GOOGLE_REGION"),
          auth_credentials:
            pick("GOOGLE_APPLICATION_CREDENTIALS") || pick("VERTEXAI_SERVICE_ACCOUNT_JSON"),
        };
      }
      case "openai_codex": {
        // OAuth session, not an API key: the gateway sends the access token as
        // the bearer and the ChatGPT account id as a header, and calls back to
        // the control plane (by row id) to refresh a 401'd token once. See
        // services/aigateway codex dispatch + /api/gateway/internal codex
        // refresh route.
        return {
          access_token: pick("CODEX_ACCESS_TOKEN"),
          account_id: pick("CODEX_ACCOUNT_ID"),
          provider_row_id: mp.id,
        };
      }
      case "gemini":
      case "google_gemini":
        return geminiCredentials(pick);
      // Fold-window compatibility: rows stored while Agent Platform was its
      // own provider carry the retired field names. Same wire shape as a
      // gemini credential naming the Agent Platform door; goes with the
      // deprecated registry entry and is deleted after the migration runs.
      case "google_agent_platform":
        return {
          api_key: pick("GOOGLE_AGENT_PLATFORM_API_KEY"),
          project_id: pick("GOOGLE_AGENT_PLATFORM_PROJECT").trim(),
          region: pick("GOOGLE_AGENT_PLATFORM_LOCATION").trim(),
        };
      default: {
        const apiKey = Object.entries(customKeys).find(([k]) => k.endsWith("_API_KEY"))?.[1];

        return { api_key: typeof apiKey === "string" ? apiKey : "" };
      }
    }
  }
}

/** A gateway row with no key field uses its saved `api-key` header, as the drawer saves it. */
function azureCredentials(
  pick: (k: string) => string,
  extraHeaders: unknown,
): Record<string, string> {
  const gatewayOnly = !pick("AZURE_OPENAI_ENDPOINT") && pick("AZURE_API_GATEWAY_BASE_URL") !== "";
  return {
    api_key:
      pick("AZURE_OPENAI_API_KEY") ||
      pick("api-key") ||
      (gatewayOnly ? apiKeyHeaderValue(extraHeaders) : ""),
    endpoint: pick("AZURE_OPENAI_ENDPOINT") || pick("AZURE_API_GATEWAY_BASE_URL"),
    api_version:
      pick("AZURE_OPENAI_API_VERSION") ||
      pick("AZURE_API_GATEWAY_VERSION") ||
      (gatewayOnly ? DEFAULT_AZURE_GATEWAY_API_VERSION : ""),
  };
}

/** A managed row's private endpoint rides the Bedrock field; a hosted gateway refuses base_url. */
function bedrockCredentials(pick: (k: string) => string): Record<string, unknown> {
  const runtimeEndpoint = pick("AWS_BEDROCK_RUNTIME_ENDPOINT");
  return {
    access_key: pick("AWS_ACCESS_KEY_ID"),
    secret_key: pick("AWS_SECRET_ACCESS_KEY"),
    session_token: pick("AWS_SESSION_TOKEN"),
    region: pick("AWS_REGION_NAME") || pick("AWS_REGION"),
    ...(runtimeEndpoint ? { bedrock_runtime_endpoint: runtimeEndpoint } : {}),
  };
}

// Maps ModelProvider.customKeys (UPPER_SNAKE_CASE, from the LiteLLM
// integration) to the Go gateway's per-provider credential shape — see
// services/aigateway/internal/dispatch/account.go #pcToBifrostKey. A
// credential with project+location routes to Agent Platform; a bare key
// goes to the Gemini API. Exported for tests: the one place these shapes are built.
function geminiCredentials(pick: (k: string) => string): Record<string, unknown> {
  // Trimmed here as well as at the schema: rows stored before the schema
  // trimmed could carry whitespace, and a whitespace-only "pair" must not
  // pick the Agent Platform door.
  const project = pick("GEMINI_PROJECT").trim();
  const location = pick("GEMINI_LOCATION").trim();

  return {
    api_key: pick("GEMINI_API_KEY") || pick("GOOGLE_API_KEY"),
    ...(project && location
      ? {
          project_id: project,
          // `region`, not `location`: buildProviderSlot looks up exactly
          // that key (the convention every other regional provider's
          // credentials follow). Using Google's own term `location` here
          // would silently leave this credential without a slot-level region.
          region: location,
        }
      : {}),
  };
}
