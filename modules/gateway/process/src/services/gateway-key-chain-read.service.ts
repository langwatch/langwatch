/**
 * Staff investigation reads of virtual keys (ADR-202): dispatch chains fenced to one
 * organization, product-managed keys included, each chain resolved the way the key's config
 * bundle is; and a key's owner and lifecycle by id, across organizations, with no key material.
 */
import {
  type GatewayKeyDispatchChain,
  type GatewayLiveKeyProviderUse,
  type GatewayProjectKeyRef,
  type GatewayVirtualKeyOpsFacts,
  parseVirtualKeyConfig,
  type VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";
import { nowInstant } from "@langwatch/time";

import type { VirtualKeyService } from "../features/virtual-key/services/virtual-key.service.ts";
import { isLangwatchModelsKeyId } from "../rules/gateway-config-wire.rules.ts";
import { ownsProviderCredential } from "../rules/virtual-key-provider-credential.rules.ts";

/** The most live keys one provider use read checks; past it the answer says it is not whole. */
export const LIVE_KEYS_CHECKED_MAX = 1_000;
/** Chains resolved at once by one provider use read, a few queries each. */
const CHAINS_IN_FLIGHT = 4;

/** Resolves one key's chain; the config materialiser is the one implementation. */
export type GatewayKeyChainDispatch = Readonly<{
  dispatchChain(vk: VirtualKeyWithScopes): Promise<GatewayKeyDispatchChain>;
}>;

type KeyReads = Pick<
  VirtualKeyService,
  | "findByIdsInternal"
  | "findLiveInOrganizationInternal"
  | "findRefsForProjectInternal"
  | "findOpsRowsByIdsInternal"
>;

export class GatewayKeyChainReadService {
  private constructor(
    private readonly virtualKeys: KeyReads,
    private readonly dispatch: GatewayKeyChainDispatch,
  ) {}

  static create(input: {
    virtualKeys: KeyReads;
    dispatch: GatewayKeyChainDispatch;
  }): GatewayKeyChainReadService {
    return new GatewayKeyChainReadService(input.virtualKeys, input.dispatch);
  }

  /** Each named key's chain, oldest first; another organization's or a missing id is left out. */
  async findKeyDispatchChains(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
  }): Promise<GatewayKeyDispatchChain[]> {
    const keys = await this.virtualKeys.findByIdsInternal({
      organizationId: input.organizationId,
      ids: [...new Set(input.virtualKeyIds)],
    });
    return Promise.all(keys.map((vk) => this.dispatch.dispatchChain(vk)));
  }

  /** Every key of the organization scoped to, or tracing into, the project, oldest first. */
  async findVirtualKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<GatewayProjectKeyRef[]> {
    const refs = await this.virtualKeys.findRefsForProjectInternal(input);
    return refs.map((ref) => ({ id: ref.id, createdAt: ref.createdAt.epochMilliseconds }));
  }

  /** The keys among these ids in any organization, oldest first; a missing id is left out. */
  async findVirtualKeyOpsFacts(input: {
    ids: readonly string[];
  }): Promise<GatewayVirtualKeyOpsFacts[]> {
    const rows = await this.virtualKeys.findOpsRowsByIdsInternal({ ids: [...new Set(input.ids)] });
    return rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.epochMilliseconds,
      revokedAt: row.revokedAt?.epochMilliseconds ?? null,
      disabledAt: row.disabledAt?.epochMilliseconds ?? null,
      scopes: row.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
    }));
  }

  /**
   * Which of these rows a live key of the organization dispatches to. Keys that route alike are
   * resolved once, and the read stops when every asked row is found in use.
   */
  async getLiveKeyProviderUse(input: {
    organizationId: string;
    modelProviderIds: readonly string[];
  }): Promise<GatewayLiveKeyProviderUse> {
    const asked = new Set(input.modelProviderIds);
    if (asked.size === 0) return { usedModelProviderIds: [], everyKeyChecked: true };
    const keys = await this.virtualKeys.findLiveInOrganizationInternal({
      organizationId: input.organizationId,
      now: nowInstant(),
      limit: LIVE_KEYS_CHECKED_MAX + 1,
    });
    const routes = [
      ...new Map(keys.slice(0, LIVE_KEYS_CHECKED_MAX).map((vk) => [routeOf(vk), vk])).values(),
    ];
    const used = new Set<string>();
    for (let at = 0; at < routes.length && used.size < asked.size; at += CHAINS_IN_FLIGHT) {
      const chains = await Promise.all(
        routes.slice(at, at + CHAINS_IN_FLIGHT).map((vk) => this.dispatch.dispatchChain(vk)),
      );
      for (const { modelProviderId } of chains.flatMap(({ chain }) => chain)) {
        if (asked.has(modelProviderId)) used.add(modelProviderId);
      }
    }
    return {
      usedModelProviderIds: [...used],
      everyKeyChecked: keys.length <= LIVE_KEYS_CHECKED_MAX,
    };
  }
}

/**
 * What a key's chain depends on: two keys with the same route dispatch to the same rows. A key
 * for LangWatch's own models never dispatches to a customer's row, so those have their own.
 */
function routeOf(vk: VirtualKeyWithScopes): string {
  if (isLangwatchModelsKeyId(vk.id)) return "langwatch-models";
  if (vk.purpose === "CONNECT" || ownsProviderCredential(vk)) return vk.id;
  return JSON.stringify([
    vk.routingPolicyId,
    vk.scopes.map(({ scopeType, scopeId }) => `${scopeType}:${scopeId}`).toSorted(),
    parseVirtualKeyConfig(vk.config).providersAllowed?.toSorted() ?? null,
  ]);
}
