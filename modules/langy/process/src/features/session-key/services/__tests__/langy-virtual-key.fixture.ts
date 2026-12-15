import type {
  GatewayMintedVirtualKey,
  GatewayPresentedVirtualKey,
} from "@langwatch/gateway-contract";
import { Temporal } from "@langwatch/time";

export const LANGY_KEY_CREATED_AT = Temporal.Instant.from("2026-09-27T00:00:00Z");

/** A freshly minted Langy key, as the gateway answers a create. */
export function mintedLangyKey(secret: string, id = "vk_1"): GatewayMintedVirtualKey {
  return {
    secret,
    virtualKey: {
      id,
      organizationId: "org_1",
      name: "Langy",
      description: null,
      status: "ACTIVE",
      purpose: "LANGY",
      externalId: null,
      metadata: {},
      disabledAt: null,
      disabledReason: null,
      expiresAt: null,
      hashedSecret: "hashed",
      displayPrefix: "lw_vk_",
      principalUserId: null,
      traceProjectId: null,
      config: {},
      revision: 1n,
      previousHashedSecret: null,
      previousSecretValidUntil: null,
      revokedAt: null,
      revokedById: null,
      createdAt: LANGY_KEY_CREATED_AT,
      updatedAt: LANGY_KEY_CREATED_AT,
      createdById: "user_1",
      lastUsedAt: null,
      routingPolicyId: null,
      routingMode: "NONE",
      scopes: [],
      principalUser: null,
      routingPolicy: null,
    },
  };
}

/** The stored Langy key as the gateway finds it by its secret; active unless overridden. */
export function storedLangyKey(
  overrides: Partial<GatewayPresentedVirtualKey> = {},
): GatewayPresentedVirtualKey {
  return {
    ...mintedLangyKey("vk-stored", "vk_stored").virtualKey,
    presentedPreviousSecret: false,
    ...overrides,
  };
}
