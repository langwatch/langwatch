import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { pMapLimited } from "@langwatch/eventing";
import type {
  GatewayApi,
  GatewayBudgetScopeType,
  GatewayBudgetWithSeats,
  GatewayDispatchChainEntry,
  GatewayGuardrailDirectionCount,
  GatewayProjectKeyRef,
  GatewayVirtualKeyOpsFacts,
} from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type {
  OrganizationApi,
  OrganizationProvisioningSummary,
} from "@langwatch/organization-contract";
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
  PROJECT_READS_IN_FLIGHT,
  scanPageOf,
  type StaffAccessFunctionRuns,
  type StaffAccessPage,
} from "../rules/staff-access-function.rules.ts";
import { mostFirstKey } from "../rules/staff-access-platform-function.rules.ts";
import { isoText } from "../rules/staff-access.rules.ts";

type ProviderReadsDeps = Readonly<{
  modelProviders: Pick<ModelProviderApi, "findOpsFactsForOrganization">;
  gateway: Pick<
    GatewayApi,
    | "findKeyDispatchChains"
    | "findVirtualKeysForProject"
    | "findVirtualKeyOpsFacts"
    | "findGuardrailDirectionCounts"
    | "listBudgetsWithHealth"
  >;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  organizations: Pick<OrganizationApi, "findProvisioningSummary" | "listAllIds">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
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
      "gateway.virtual_keys_by_id": (call) => this.keysById(call),
      "orgs.over_blocking_budget": (call) => this.overBlockingBudget(call),
      "gateway.guardrail_direction_differences": (call) => this.directionDifferences(call),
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

  /** Each asked id in the order asked, once: its key and owning organization, or not found. */
  private async keysById({
    input,
  }: {
    input: StaffAccessFunctionInput<"gateway.virtual_keys_by_id">;
  }): Promise<StaffAccessFunctionOutput<"gateway.virtual_keys_by_id">> {
    const ids = [...new Set(input.ids)];
    const keys = await this.deps.gateway.findVirtualKeyOpsFacts({ ids });
    const byId = new Map(keys.map((key) => [key.id, key]));
    const organizationIds = [...new Set(keys.map((key) => key.organizationId))];
    const summaries = await Promise.all(
      organizationIds.map((id) => this.deps.organizations.findProvisioningSummary(id)),
    );
    const organizations = new Map(
      summaries.flatMap((summary) => (summary ? [[summary.id, summary] as const] : [])),
    );
    const items = ids.map((id) => {
      const key = byId.get(id);
      return key
        ? keyRowOf({ key, organization: organizations.get(key.organizationId) ?? null })
        : notFoundRowOf(id);
    });
    return { items, total: items.length, truncated: false, nextCursor: null };
  }

  private overBlockingBudget({
    input,
  }: {
    input: StaffAccessFunctionInput<"orgs.over_blocking_budget">;
  }): Promise<StaffAccessFunctionOutput<"orgs.over_blocking_budget">> {
    return scanPageOf({
      listIds: (page) => this.deps.organizations.listAllIds(page),
      check: async (organizationId) => {
        const { budgets, spendAvailable } =
          await this.deps.gateway.listBudgetsWithHealth(organizationId);
        const blocking = budgets.filter(blocksWholeScope);
        // A page that left out an organization it could not total would read as "not over".
        if (blocking.length > 0 && !spendAvailable) {
          throw new Error(`the budget spend of organization ${organizationId} could not be read`);
        }
        return blocking.some(isSpent) ? { organizationId } : null;
      },
      name: "orgs.over_blocking_budget",
      ...pageInputOf(input),
    });
  }

  /** The counts over every organization; only the page's organizations are looked up. */
  private async directionDifferences({
    input,
  }: {
    input: StaffAccessFunctionInput<"gateway.guardrail_direction_differences">;
  }): Promise<StaffAccessFunctionOutput<"gateway.guardrail_direction_differences">> {
    const counts = await this.deps.gateway.findGuardrailDirectionCounts();
    const page = pageOf({
      rows: counts.filter((count) => count.keysThatDiffer + count.inactiveKeysThatDiffer > 0),
      keyOf: (count) =>
        mostFirstKey({
          count: count.keysThatDiffer,
          id: mostFirstKey({ count: count.inactiveKeysThatDiffer, id: count.organizationId }),
        }),
      name: "gateway.guardrail_direction_differences",
      ...pageInputOf(input),
    });
    const paid = await this.paidPlansOf(page.items);
    return {
      keysWithGuardrail: counts.reduce((sum, count) => sum + count.keysWithGuardrail, 0),
      keysThatDiffer: counts.reduce((sum, count) => sum + count.keysThatDiffer, 0),
      inactiveKeysThatDiffer: counts.reduce((sum, count) => sum + count.inactiveKeysThatDiffer, 0),
      organizations: {
        ...page,
        items: page.items.map(({ organizationId, keysThatDiffer, inactiveKeysThatDiffer }) => ({
          organizationId,
          paid: paid.get(organizationId) ?? null,
          keysThatDiffer,
          inactiveKeysThatDiffer,
        })),
      },
    };
  }

  /** Whether each organization's plan is paid; a deleted one is left out. */
  private async paidPlansOf(
    counts: readonly GatewayGuardrailDirectionCount[],
  ): Promise<Map<string, boolean>> {
    const paid = new Map<string, boolean>();
    await pMapLimited({
      items: [...counts],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async ({ organizationId }) => {
        const summary = await this.deps.organizations.findProvisioningSummary(organizationId);
        if (!summary) return;
        const plan = await this.deps.entitlements.getActivePlan({ organizationId });
        paid.set(organizationId, !plan.free);
      },
    });
    return paid;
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

/** The scopes an online evaluation's judge calls are charged to (ADR-275). */
const WHOLE_SCOPES: readonly GatewayBudgetScopeType[] = ["ORGANIZATION", "TEAM", "PROJECT"];

function blocksWholeScope({ onBreach, scopeType }: GatewayBudgetWithSeats): boolean {
  return onBreach === "BLOCK" && WHOLE_SCOPES.includes(scopeType);
}

function isSpent({ spentUsd, limitUsd }: GatewayBudgetWithSeats): boolean {
  return Number(spentUsd.toString()) >= Number(limitUsd.toString());
}

type KeyRow = StaffAccessFunctionOutput<"gateway.virtual_keys_by_id">["items"][number];

/** A found key with its organization; an organization deleted since leaves its fields null. */
function keyRowOf({
  key,
  organization,
}: {
  key: GatewayVirtualKeyOpsFacts;
  organization: OrganizationProvisioningSummary | null;
}): KeyRow {
  return {
    virtualKeyId: key.id,
    found: true,
    organizationId: key.organizationId,
    organizationSlug: organization?.slug ?? null,
    organizationName: organization?.name ?? null,
    organizationCreatedAt: organization ? isoText(organization.createdAt) : null,
    name: key.name,
    status: key.status,
    purpose: key.purpose,
    createdAt: isoOfMs(key.createdAt),
    revokedAt: key.revokedAt === null ? null : isoOfMs(key.revokedAt),
    disabledAt: key.disabledAt === null ? null : isoOfMs(key.disabledAt),
    principalUserId: key.principalUserId,
    traceProjectId: key.traceProjectId,
    scopes: key.scopes.map(({ scopeType, scopeId }) => `${scopeType}:${scopeId}`),
  };
}

function notFoundRowOf(virtualKeyId: string): KeyRow {
  return {
    virtualKeyId,
    found: false,
    organizationId: null,
    organizationSlug: null,
    organizationName: null,
    organizationCreatedAt: null,
    name: null,
    status: null,
    purpose: null,
    createdAt: null,
    revokedAt: null,
    disabledAt: null,
    principalUserId: null,
    traceProjectId: null,
    scopes: [],
  };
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
