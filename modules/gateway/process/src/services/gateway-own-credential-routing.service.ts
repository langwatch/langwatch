/**
 * Routing for a virtual key that carries its own provider credential: that one slot and nothing
 * else, never a scope provider or the hosted upstream.
 */
import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";

import type { GatewayVirtualKeyRepository } from "../repositories/gateway-virtual-key.repository.ts";
import {
  type GatewayConfigAssembly,
  type GatewayModelProviderCredentials,
  buildProviderSlot,
  type ProviderSlot,
} from "../rules/gateway-config-wire.rules.ts";
import { ownCredentialProviderRow } from "../rules/virtual-key-provider-credential.rules.ts";

const logger = createLogger("langwatch:gateway:own-credential-routing");

/** A key's own provider credential, opened for its bundle only. */
export type GatewayOwnCredentials = Pick<GatewayVirtualKeyRepository, "findProviderCredentialKeys">;

/** The synthesized row's bag is already open, so the slot reads it as is. */
const OPEN_KEYS: GatewayModelProviderCredentials = {
  readCustomKeys: (stored) =>
    typeof stored === "object" && stored !== null && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {},
};

export type GatewayOwnCredentialRouting = Readonly<{
  slots: ProviderSlot[];
  exclusions: {
    routing_excluded_providers: [];
    access_excluded_providers: [];
    routing_policy_name: string | null;
  };
  providersAllowed: null;
  modelsAllowed: string[] | null;
}>;

export class GatewayOwnCredentialRoutingService {
  private constructor(
    private readonly ownCredentials: GatewayOwnCredentials | undefined,
    private readonly assembly: GatewayConfigAssembly,
  ) {}

  /** Without a credentials source a key with its own credential dispatches to nothing. */
  static create({
    ownCredentials,
    assembly,
  }: {
    ownCredentials: GatewayOwnCredentials | undefined;
    assembly: GatewayConfigAssembly;
  }): GatewayOwnCredentialRoutingService {
    return new GatewayOwnCredentialRoutingService(ownCredentials, assembly);
  }

  /** The key's one slot. A seal that will not open dispatches to nothing, never to anyone else. */
  async route(vk: VirtualKeyWithScopes): Promise<GatewayOwnCredentialRouting> {
    const keys =
      (await this.ownCredentials?.findProviderCredentialKeys({
        id: vk.id,
        organizationId: vk.organizationId,
      })) ?? null;
    const exclusions = {
      routing_excluded_providers: [] as [],
      access_excluded_providers: [] as [],
      routing_policy_name: vk.routingPolicy?.name ?? null,
    };
    if (!keys) {
      logger.warn(
        { virtualKeyId: vk.id },
        "a virtual key's own provider credential would not open; its bundle dispatches to nothing",
      );
      return { slots: [], exclusions, providersAllowed: null, modelsAllowed: null };
    }
    const slot = buildProviderSlot({
      mp: ownCredentialProviderRow({ virtualKey: vk, keys }),
      index: 0,
      credentialReader: OPEN_KEYS,
      assembly: this.assembly,
    });
    const slots: ProviderSlot[] = [keys.models ? { ...slot, models: keys.models } : slot];
    return { slots, exclusions, providersAllowed: null, modelsAllowed: keys.models };
  }
}
