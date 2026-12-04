import type {
  GatewayApi,
  GatewayDispatchChainEntry,
  GatewayProjectKeyRef,
} from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionBadInputError,
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_PROVIDER_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  isoOfMs,
  pageInputOf,
  pageOf,
  type StaffAccessFunctionRuns,
  type StaffAccessPage,
} from "../rules/staff-access-function.rules.ts";

type ProviderReadsDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "findOpsFactsForOrganization">;
  gateway: Pick<GatewayApi, "findKeyDispatchChains" | "findVirtualKeysForProject">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
}>;

type Name = keyof typeof STAFF_ACCESS_PROVIDER_FUNCTIONS;
type Call<N extends Name> = { input: StaffAccessFunctionInput<N>; organizationId: string };

/** The provider ops functions' reads, each through the owning module's `*Api` (§3). */
export class StaffAccessProviderFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<Name>;

  private constructor(private readonly deps: ProviderReadsDeps) {
    this.reads = {
      "org.model_providers": (call) => this.modelProviders(call),
      "org.gateway_key_chain": (call) => this.keyChains(call),
    };
  }

  static create(deps: ProviderReadsDeps): StaffAccessProviderFunctionReadsService {
    return new StaffAccessProviderFunctionReadsService(deps);
  }

  private async modelProviders({
    input,
    organizationId,
  }: Call<"org.model_providers">): Promise<StaffAccessFunctionOutput<"org.model_providers">> {
    const facts = await this.deps.modelProviders.findOpsFactsForOrganization({ organizationId });
    const rows = facts.flatMap((fact) => {
      const row = {
        id: fact.id,
        provider: fact.provider,
        enabled: fact.enabled,
        fallbackPriority: fact.fallbackPriority,
        createdAt: isoOfMs(fact.createdAt),
        updatedAt: isoOfMs(fact.updatedAt),
        hasStoredKey: fact.hasStoredKey,
        keyFingerprint: fact.keyFingerprint,
      };
      const scopes = fact.scopes.length > 0 ? fact.scopes : [{ scopeType: null, scopeId: null }];
      return scopes.map(({ scopeType, scopeId }) => ({ ...row, scopeType, scopeId }));
    });
    return pageOf({
      rows,
      keyOf: (row) => `${row.createdAt}|${row.id}|${row.scopeType ?? ""}|${row.scopeId ?? ""}`,
      name: "org.model_providers",
      ...pageInputOf(input),
    });
  }

  /**
   * One key's chain, or each key of one project, a page at a time.
   * @throws {StaffFunctionBadInputError} unless exactly one of a key id or a project id is given,
   *   or for a cursor beside a key id
   * @throws {StaffFunctionNotFoundError} for a key or project outside the organization
   */
  private async keyChains({
    input,
    organizationId,
  }: Call<"org.gateway_key_chain">): Promise<StaffAccessFunctionOutput<"org.gateway_key_chain">> {
    if ((input.virtualKeyId === undefined) === (input.projectId === undefined)) {
      throw new StaffFunctionBadInputError({ issues: ["name one of virtualKeyId or projectId"] });
    }
    if (input.virtualKeyId !== undefined && input.cursor !== undefined) {
      throw new StaffFunctionBadInputError({ issues: ["a cursor pages a project's keys only"] });
    }
    const refs = await this.keyRefsOf({ input, organizationId });
    const page = pageOf({
      rows: refs,
      keyOf: oldestFirstKeyOf,
      name: "org.gateway_key_chain",
      ...pageInputOf(input),
    });
    const chains = await this.deps.gateway.findKeyDispatchChains({
      organizationId,
      virtualKeyIds: page.items.map((ref) => ref.id),
    });
    if (input.virtualKeyId !== undefined && chains.length === 0) {
      throw new StaffFunctionNotFoundError();
    }
    const items = chains.map((chain) => ({
      virtualKeyId: chain.virtualKeyId,
      traceProjectId: chain.traceProjectId,
      status: chain.status,
      purpose: chain.purpose,
      routingMode: chain.routingMode,
      routingPolicyId: chain.routingPolicyId,
      providersAllowed: chain.providersAllowed ? [...chain.providersAllowed] : null,
      chain: wholePageOf(chain.chain),
      routingExcluded: wholePageOf(chain.routingExcluded),
      accessExcluded: wholePageOf(chain.accessExcluded),
    }));
    return { ...page, items };
  }

  /** The keys the input names, refusing a project of another organization. */
  private async keyRefsOf({
    input,
    organizationId,
  }: Call<"org.gateway_key_chain">): Promise<GatewayProjectKeyRef[]> {
    if (input.virtualKeyId !== undefined) return [{ id: input.virtualKeyId, createdAt: 0 }];
    const projectId = input.projectId ?? "";
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (!projectIds.includes(projectId)) throw new StaffFunctionNotFoundError();
    return this.deps.gateway.findVirtualKeysForProject({ organizationId, projectId });
  }
}

/** Pages a project's keys oldest first, as the gateway answers them; the id breaks ties. */
function oldestFirstKeyOf(ref: GatewayProjectKeyRef): string {
  return `${String(ref.createdAt).padStart(16, "0")}|${ref.id}`;
}

/** A chain list as one whole page: a key reaches a handful of providers, never a next cursor. */
function wholePageOf(
  entries: readonly GatewayDispatchChainEntry[],
): StaffAccessPage<{ modelProviderId: string; provider: string }> {
  return {
    items: entries.map(({ modelProviderId, provider }) => ({ modelProviderId, provider })),
    total: entries.length,
    truncated: false,
    nextCursor: null,
  };
}
