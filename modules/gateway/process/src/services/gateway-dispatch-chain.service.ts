/**
 * The providers a key dispatches to and why the others were dropped: the step config
 * materialisation ships, and the chain staff reads answer without any credential (ADR-202).
 */
import {
  type GatewayDispatchChainEntry,
  type GatewayKeyDispatchChain,
  type ModelProvider,
  PROVIDER_TYPE_BY_CREDENTIAL_KIND,
  parseVirtualKeyConfig,
  type VirtualKeyProviderCredentialSummary,
  type VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

import {
  isLangwatchModelsKeyId,
  NO_PROVIDER_EXCLUSIONS,
  providerExclusions,
  providerExclusionWire,
  type ProviderExclusionWire,
} from "../rules/gateway-config-wire.rules.ts";
import {
  OWN_CREDENTIAL_PROVIDER_ID_PREFIX,
  ownsProviderCredential,
} from "../rules/virtual-key-provider-credential.rules.ts";
import {
  CONNECT_LANGWATCH_PROVIDER_ID,
  CONNECT_LANGWATCH_PROVIDER_TYPE,
  type GatewayConnectUpstreamService,
} from "./gateway-connect-upstream.service.ts";
import type { GatewayScopeResolutionService } from "./gateway-scope-resolution.service.ts";

export class GatewayDispatchChainService {
  private constructor(
    private readonly scopeResolution: GatewayScopeResolutionService,
    private readonly connectUpstream: GatewayConnectUpstreamService | undefined,
  ) {}

  static create(input: {
    scopeResolution: GatewayScopeResolutionService;
    connectUpstream: GatewayConnectUpstreamService | undefined;
  }): GatewayDispatchChainService {
    return new GatewayDispatchChainService(input.scopeResolution, input.connectUpstream);
  }

  /**
   * Providers this key dispatches to, plus the three wire fields naming why a resolved provider
   * was not used. The eligible set is already routing-policy-applied, so scope-reachable minus
   * dispatch is what the policy dropped and the allowlist complement is what access dropped.
   */
  async dispatchAndExclusions(
    vk: VirtualKeyWithScopes,
    eligibleProviders: ModelProvider[],
    allowed: string[] | null,
  ): Promise<{
    providers: ModelProvider[];
    exclusions: {
      routing_excluded_providers: ProviderExclusionWire[];
      access_excluded_providers: ProviderExclusionWire[];
      routing_policy_name: string | null;
    };
  }> {
    if (isLangwatchModelsKeyId(vk.id)) return { providers: [], exclusions: NO_PROVIDER_EXCLUSIONS };
    const providers = allowed
      ? eligibleProviders.filter((mp) => allowed.includes(mp.id))
      : eligibleProviders;
    const scopeReachable = await this.scopeResolution.scopeReachableModelProvidersForVk(vk);
    const { routingExcluded, accessExcluded } = providerExclusions({
      scopeReachable,
      eligibleProviders,
      allowed,
    });

    return {
      providers,
      exclusions: {
        routing_excluded_providers: routingExcluded.map(providerExclusionWire),
        access_excluded_providers: accessExcluded.map(providerExclusionWire),
        routing_policy_name: vk.routingPolicy?.name ?? null,
      },
    };
  }

  /**
   * The dispatch chain materialise ships for this key, without reading any credential: the same
   * eligible set, allowlist filter, exclusions and upstream slot, for staff reads (ADR-202).
   */
  async dispatchChain(vk: VirtualKeyWithScopes): Promise<GatewayKeyDispatchChain> {
    if (ownsProviderCredential(vk)) return ownCredentialChain(vk, vk.providerCredential ?? null);
    const eligibleProviders = await this.scopeResolution.eligibleModelProvidersForVk(vk);
    const config = parseVirtualKeyConfig(vk.config);
    const { providers, exclusions } = await this.dispatchAndExclusions(
      vk,
      eligibleProviders,
      config.providersAllowed,
    );
    const connected = this.connectUpstream
      ? await this.connectUpstream.existsForOrganization(vk.organizationId)
      : false;
    const entryOf = (wire: { id: string; type: string }): GatewayDispatchChainEntry => ({
      modelProviderId: wire.id,
      provider: wire.type,
    });
    const own = providers.map((mp) => entryOf(providerExclusionWire(mp)));
    return {
      virtualKeyId: vk.id,
      traceProjectId: vk.traceProjectId,
      status: vk.status,
      purpose: vk.purpose,
      routingMode: vk.routingMode,
      routingPolicyId: vk.routingPolicyId,
      routingPolicyName: exclusions.routing_policy_name,
      providersAllowed: config.providersAllowed,
      chain: connected
        ? [
            ...own,
            entryOf({ id: CONNECT_LANGWATCH_PROVIDER_ID, type: CONNECT_LANGWATCH_PROVIDER_TYPE }),
          ]
        : own,
      routingExcluded: exclusions.routing_excluded_providers.map(entryOf),
      accessExcluded: exclusions.access_excluded_providers.map(entryOf),
    };
  }
}

/** A key with its own credential dispatches to that one slot and reaches nothing else. */
function ownCredentialChain(
  vk: VirtualKeyWithScopes,
  credential: VirtualKeyProviderCredentialSummary | null,
): GatewayKeyDispatchChain {
  return {
    virtualKeyId: vk.id,
    traceProjectId: vk.traceProjectId,
    status: vk.status,
    purpose: vk.purpose,
    routingMode: vk.routingMode,
    routingPolicyId: vk.routingPolicyId,
    routingPolicyName: vk.routingPolicy?.name ?? null,
    providersAllowed: null,
    // A stored value that does not read ships no slot, so the chain is empty too.
    chain: credential
      ? [
          {
            modelProviderId: `${OWN_CREDENTIAL_PROVIDER_ID_PREFIX}${vk.id}`,
            provider: PROVIDER_TYPE_BY_CREDENTIAL_KIND[credential.kind],
          },
        ]
      : [],
    routingExcluded: [],
    accessExcluded: [],
  };
}
