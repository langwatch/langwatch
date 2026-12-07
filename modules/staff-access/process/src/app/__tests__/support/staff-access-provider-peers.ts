/**
 * The provider ops functions' peers: model provider rows and gateway key chains for ACME, as the
 * owning modules answer them. Each module's own read is proven in that module.
 * @see modules/staff-access/specs/staff-access-functions-providers.feature
 */
import type {
  GatewayApi,
  GatewayKeyDispatchChain,
  GatewayVirtualKeyOpsFacts,
} from "@langwatch/gateway-contract";
import type { ModelProviderApi, ModelProviderOpsFacts } from "@langwatch/model-provider-contract";

export type ProviderPeerState = {
  /** The organization ids each model provider read was asked for. */
  providerAsks: string[];
  /** The key ids each dispatch chain read was asked for. */
  chainAsks: string[][];
  /** The key ids each keys-by-id read was asked for. */
  opsFactAsks: string[][];
};

export function providerPeerState(): ProviderPeerState {
  return { providerAsks: [], chainAsks: [], opsFactAsks: [] };
}

const ROWS: Record<string, ModelProviderOpsFacts[]> = {
  org_acme: [
    {
      id: "mp_openai",
      provider: "openai",
      scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_acme" }],
      enabled: true,
      fallbackPriority: 1,
      createdAt: Date.parse("2026-10-01T00:00:00Z"),
      updatedAt: Date.parse("2026-11-01T00:00:00Z"),
      hasStoredKey: true,
      keyFingerprint: "1a2b3c4d",
    },
    {
      id: "mp_anthropic",
      provider: "anthropic",
      scopes: [{ scopeType: "TEAM", scopeId: "team_acme" }],
      enabled: true,
      fallbackPriority: null,
      createdAt: Date.parse("2026-10-02T00:00:00Z"),
      updatedAt: Date.parse("2026-10-02T00:00:00Z"),
      hasStoredKey: true,
      keyFingerprint: "5e6f7a8b",
    },
    {
      id: "mp_azure",
      provider: "azure",
      scopes: [{ scopeType: "PROJECT", scopeId: "org_acme_project" }],
      enabled: false,
      fallbackPriority: null,
      createdAt: Date.parse("2026-10-03T00:00:00Z"),
      updatedAt: Date.parse("2026-10-03T00:00:00Z"),
      hasStoredKey: false,
      keyFingerprint: null,
    },
  ],
  org_globex: [
    {
      id: "mp_globex",
      provider: "openai",
      scopes: [{ scopeType: "ORGANIZATION", scopeId: "org_globex" }],
      enabled: true,
      fallbackPriority: null,
      createdAt: Date.parse("2026-10-01T00:00:00Z"),
      updatedAt: Date.parse("2026-10-01T00:00:00Z"),
      hasStoredKey: true,
      keyFingerprint: "99999999",
    },
  ],
};

function chainOf({
  virtualKeyId,
  organizationId,
}: {
  virtualKeyId: string;
  organizationId: string;
}): GatewayKeyDispatchChain {
  return {
    virtualKeyId,
    traceProjectId: `${organizationId}_project`,
    status: "ACTIVE",
    purpose: "USER",
    routingMode: "POLICY",
    routingPolicyId: "rp_acme",
    routingPolicyName: "Anthropic first",
    providersAllowed: ["mp_anthropic", "mp_openai"],
    chain: [
      { modelProviderId: "mp_anthropic", provider: "anthropic" },
      { modelProviderId: "mp_openai", provider: "openai" },
    ],
    routingExcluded: [],
    accessExcluded: [{ modelProviderId: "mp_azure", provider: "azure" }],
  };
}

/** The gateway's answer for keys by id, oldest first, across organizations. */
const OPS_FACTS: GatewayVirtualKeyOpsFacts[] = [
  {
    id: "vk_acme_one",
    organizationId: "org_acme",
    name: "Support bot",
    status: "ACTIVE",
    purpose: "USER",
    createdAt: Date.parse("2026-10-01T00:00:00Z"),
    revokedAt: null,
    disabledAt: null,
    principalUserId: "user_acme_ben",
    traceProjectId: "org_acme_project",
    scopes: [
      { scopeType: "ORGANIZATION", scopeId: "org_acme" },
      { scopeType: "PROJECT", scopeId: "org_acme_project" },
    ],
  },
  {
    id: "vk_globex",
    organizationId: "org_globex",
    name: "Langy",
    status: "REVOKED",
    purpose: "LANGY",
    createdAt: Date.parse("2026-10-02T00:00:00Z"),
    revokedAt: Date.parse("2026-11-02T00:00:00Z"),
    disabledAt: null,
    principalUserId: null,
    traceProjectId: null,
    scopes: [{ scopeType: "PROJECT", scopeId: "org_globex_project" }],
  },
];

const KEYS: Record<string, string[]> = {
  org_acme: ["vk_acme_one", "vk_acme_two"],
  org_globex: ["vk_globex"],
};

export const providerPeers = {
  modelProviders: (
    state: ProviderPeerState,
  ): Pick<ModelProviderApi, "findOpsFactsForOrganization"> => ({
    findOpsFactsForOrganization: async ({ organizationId }) => {
      state.providerAsks.push(organizationId);
      return ROWS[organizationId] ?? [];
    },
  }),
  gateway: (
    state: ProviderPeerState,
  ): Pick<
    GatewayApi,
    "findKeyDispatchChains" | "findVirtualKeysForProject" | "findVirtualKeyOpsFacts"
  > => ({
    findVirtualKeyOpsFacts: async ({ ids }) => {
      state.opsFactAsks.push([...ids]);
      return OPS_FACTS.filter((key) => ids.includes(key.id));
    },
    findKeyDispatchChains: async ({ organizationId, virtualKeyIds }) => {
      state.chainAsks.push([...virtualKeyIds]);
      const owned = KEYS[organizationId] ?? [];
      return virtualKeyIds
        .filter((id) => owned.includes(id))
        .map((virtualKeyId) => chainOf({ virtualKeyId, organizationId }));
    },
    findVirtualKeysForProject: async ({ organizationId, projectId }) =>
      projectId === `${organizationId}_project`
        ? (KEYS[organizationId] ?? []).map((id, index) => ({ id, createdAt: 1_000 + index }))
        : [],
  }),
};
