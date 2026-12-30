import { MANAGED_MODELS, type VirtualKeyWithScopes } from "@langwatch/gateway-contract";
/**
 * Resolves the eligible model-provider set and order for a virtual key in two passes: eligibility
 * takes every provider reachable through the upward scope cascade, skipping disabled and
 * soft-deleted rows, and ordering follows the routing policy or else fallback priority.
 */
import { isDispatchableProvider, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type {
  EligibleModelProvider,
  GatewayScopeResolutionRepository,
} from "../repositories/gateway-scope-resolution.repository.ts";
import type { GatewayPersistenceTransaction } from "../repositories/gateway-transaction.repository.ts";
import { platformProviderRows } from "../rules/gateway-platform-providers.rules.ts";
import type { LicenceStanding } from "../rules/langwatch-models-licence.rules.ts";

/** The providers the deployment holds its own keys for, as the model-provider peer answers them. */
export type GatewayPlatformProviders = Pick<ModelProviderApi, "platformProviderChain">;

/**
 * Which model providers a virtual key reaches, and in which dispatch order.
 */
export class GatewayScopeResolutionService {
  private constructor(
    private readonly repository: GatewayScopeResolutionRepository,
    private readonly platformProviders: GatewayPlatformProviders,
    private readonly projects: Pick<ProjectApi, "listNamesByIds">,
  ) {}

  static create(input: {
    repository: GatewayScopeResolutionRepository;
    platformProviders: GatewayPlatformProviders;
    projects: Pick<ProjectApi, "listNamesByIds">;
  }): GatewayScopeResolutionService {
    return new GatewayScopeResolutionService(
      input.repository,
      input.platformProviders,
      input.projects,
    );
  }

  /**
   * Providers a key reaches through its scope graph alone, intersected with routable rows and with
   * the routing policy not applied. This is the set an allowlist may name and the drawer offers: a
   * policy narrows what the gateway dispatches to, never what the allowlist may hold.
   */
  async scopeReachableModelProvidersForVk(
    vk: VirtualKeyWithScopes,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<EligibleModelProvider[]> {
    const scopes = await this.reachableScopes(vk);
    const reachable = await this.repository.findProvidersReachableFromScopes({
      ...scopes,
      transaction,
    });

    return reachable.filter((mp) => isDispatchableProvider(mp.provider));
  }

  /**
   * Providers a key dispatches to, in order: the scope-reachable set intersected with the policy's
   * providers and reordered when a routing policy is set. The config materialiser builds the flat
   * provider chain from it; allowlist validation uses the scope-reachable set instead.
   */
  async eligibleModelProvidersForVk(
    vk: VirtualKeyWithScopes,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<EligibleModelProvider[]> {
    if (vk.purpose === "CONNECT") {
      return this.managedKeyProviders(vk, transaction);
    }

    const candidates = await this.scopeReachableModelProvidersForVk(vk, transaction);
    if (candidates.length === 0) {
      return [];
    }

    if (vk.routingPolicyId) {
      const policy = await this.repository.findRoutingPolicyOrder({
        routingPolicyId: vk.routingPolicyId,
        transaction,
      });
      if (!policy || policy.organizationId !== vk.organizationId) {
        return [];
      }

      const orderedIds = parseModelProviderIds(policy.modelProviderIds);
      if (orderedIds.length === 0) {
        return [];
      }

      const byId = new Map(candidates.map((mp) => [mp.id, mp]));

      return orderedIds
        .map((id) => byId.get(id))
        .filter((mp): mp is EligibleModelProvider => Boolean(mp));
    }

    return candidates.toSorted(deterministicMpOrder);
  }

  /** A licence's managed key entitled to managed models serves LangWatch models (ADR-271). */
  async isEntitledLicence({ vk }: { vk: VirtualKeyWithScopes }): Promise<boolean> {
    return (await this.licenceStandingOf({ vk })) === "entitled";
  }

  /** A key's licence standing for LangWatch models: not a licence, entitled or not (ADR-271). */
  async licenceStandingOf({
    vk,
    transaction,
  }: {
    vk: Pick<VirtualKeyWithScopes, "id" | "organizationId" | "purpose"> | null;
    transaction?: GatewayPersistenceTransaction;
  }): Promise<LicenceStanding> {
    if (vk?.purpose !== "CONNECT") return "none";
    const services = await this.repository.findManagedKeyConnectServices({
      virtualKeyId: vk.id,
      organizationId: vk.organizationId,
      transaction,
    });
    return services.includes(MANAGED_MODELS) ? "entitled" : "not_entitled";
  }

  /**
   * A license's managed key never reaches the customer's own credentials (ADR-156 section 8):
   * it dispatches on the platform chain when its stored services name managed models, else nowhere.
   */
  private async managedKeyProviders(
    vk: VirtualKeyWithScopes,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<EligibleModelProvider[]> {
    if ((await this.licenceStandingOf({ vk, transaction })) !== "entitled") {
      return [];
    }

    return platformProviderRows({
      organizationId: vk.organizationId,
      chain: await this.platformProviders.platformProviderChain(),
    });
  }

  /**
   * The organization, team and project ids a key's scope entries reach. A
   * PROJECT scope also reaches its own team, so a provider shared with the
   * team is visible to a key scoped only at the project.
   */
  private async reachableScopes(
    vk: VirtualKeyWithScopes,
  ): Promise<{ organizationIds: string[]; teamIds: string[]; projectIds: string[] }> {
    const organizationIds = new Set<string>([vk.organizationId]);
    const teamIds = new Set<string>();
    const projectIds = new Set<string>();

    for (const entry of vk.scopes) {
      switch (entry.scopeType) {
        case "ORGANIZATION":
          organizationIds.add(entry.scopeId);
          break;
        case "TEAM":
          teamIds.add(entry.scopeId);
          break;
        case "PROJECT":
          projectIds.add(entry.scopeId);
          break;
      }
    }

    if (projectIds.size > 0) {
      // A project read needs no transaction: the gateway writes no project row.
      const inherited = await this.projects.listNamesByIds({ projectIds: [...projectIds] });
      for (const project of inherited) {
        teamIds.add(project.teamId);
      }
    }

    return {
      organizationIds: [...organizationIds],
      teamIds: [...teamIds],
      projectIds: [...projectIds],
    };
  }
}

function deterministicMpOrder(a: EligibleModelProvider, b: EligibleModelProvider): number {
  const pa = a.fallbackPriorityGlobal;
  const pb = b.fallbackPriorityGlobal;
  if (pa !== null && pb !== null && pa !== pb) {
    return pa - pb;
  }

  if (pa !== null && pb === null) {
    return -1;
  }

  if (pa === null && pb !== null) {
    return 1;
  }

  return a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds;
}

function parseModelProviderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
}
