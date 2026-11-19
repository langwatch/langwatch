/**
 * Materialises the internal gateway config bundle. Since the virtual-key binding collapse the
 * model provider absorbed the old gateway credential's fields, and a key's eligible-provider set
 * computes from its scope graph plus the optional routing policy's ordering.
 */
import { createHash } from "node:crypto";

import {
  type GatewayConnectUpstream,
  type GatewayKeyDispatchChain,
  type ModelProvider,
  type VirtualKeyWithScopes,
  computeBudgetPeriodFloorMs,
  parseVirtualKeyConfig,
  type GatewayResolvedBudget,
} from "@langwatch/gateway-contract";
import { resolveLangyMirrorTier } from "@langwatch/langy-contract";
import {
  type ModelProviderApi,
  ModelProviderCustomKeysMissingError,
  ModelProviderNotFoundError,
  PLATFORM_PROVIDER_ID_PREFIX,
  type PrivateEndpointBindingWire,
  privateEndpointsField,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import type { GatewayBudgetSpendRepository } from "../repositories/gateway-budget-spend.repository.ts";
import { keyScopesReachProject } from "../rules/gateway-a2a-target.rules.ts";
import {
  type GatewayConfigAssembly,
  type GatewayModelProviderCredentials,
  budgetToWire,
  confineToLangwatchModels,
  langwatchModelsVersionParts,
  buildProviderSlot,
  cacheRuleToWire,
  toExpiresAtWire,
  guardrailAttachmentToWire,
  guardrailToWire,
  resolvePolicySideOfBundle,
  routingModeToWire,
  type GatewayConfigPayload,
} from "../rules/gateway-config-wire.rules.ts";
import { ownsProviderCredential } from "../rules/virtual-key-provider-credential.rules.ts";
import type { GatewayA2aTargetService } from "./gateway-a2a-target.service.ts";
import { GatewayConnectUpstreamService } from "./gateway-connect-upstream.service.ts";
import { GatewayDispatchChainService } from "./gateway-dispatch-chain.service.ts";
import {
  type GatewayOwnCredentials,
  GatewayOwnCredentialRoutingService,
} from "./gateway-own-credential-routing.service.ts";
import type { GatewayScopeResolutionService } from "./gateway-scope-resolution.service.ts";
import type { GatewayTraceExportKeyService } from "./gateway-trace-export-key.service.ts";
import type { GatewayService } from "./gateway.service.ts";

const logger = createLogger("langwatch:gateway:config-materialiser");

/**
 * How long the config endpoint waits for the ClickHouse spend read before it ships the stored
 * spend instead. Well under the gateway's 10s config fetch timeout, so a slow replica costs
 * budget freshness, not the key's config.
 */
export const CONFIG_SPEND_READ_TIMEOUT_MS = 2_000;

/**
 * Model provider reads: a row's keys for the bundle, its keys window for the version token, and
 * the organization's bound hostnames (ADR-203).
 */
export type GatewayCustomKeys = Pick<
  ModelProviderApi,
  "getGatewayCustomKeys" | "getGatewayKeysEpoch" | "privateEndpointBindingsForOrganization"
>;

const NO_KEYS: GatewayModelProviderCredentials = { readCustomKeys: () => ({}) };
const PLAIN_KEYS: GatewayModelProviderCredentials = {
  readCustomKeys: (stored) => (isKeyBag(stored) ? stored : {}),
};

function isKeyBag(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class GatewayConfigMaterialiserService {
  private readonly scopeResolution: GatewayScopeResolutionService;
  private readonly projects: ProjectApi;
  private readonly chRepo: GatewayBudgetSpendRepository | null;
  private readonly budgetDecisions: GatewayService;
  private readonly modelProviders: GatewayCustomKeys;
  private readonly assembly: GatewayConfigAssembly;
  private readonly langyMirrorProjectId: string | undefined;
  private readonly connectUpstream: GatewayConnectUpstreamService | undefined;
  private readonly traceExportKeys: GatewayTraceExportKeyService | undefined;
  private readonly a2aTargets: GatewayA2aTargetService | undefined;
  private readonly dispatch: GatewayDispatchChainService;
  private readonly ownCredentialRouting: GatewayOwnCredentialRoutingService;

  private constructor(
    /** Which providers a key reaches, and in which dispatch order. */
    {
      scopeResolution,
      projects,
      chRepo,
      budgetDecisions,
      modelProviders,
      assembly,
      langyMirrorProjectId,
      connectUpstream,
      traceExportKeys,
      a2aTargets,
      ownCredentials,
    }: {
      scopeResolution: GatewayScopeResolutionService;
      projects: ProjectApi;
      chRepo: GatewayBudgetSpendRepository | null;
      budgetDecisions: GatewayService;
      modelProviders: GatewayCustomKeys;
      assembly: GatewayConfigAssembly;
      langyMirrorProjectId: string | undefined;
      connectUpstream: GatewayConnectUpstreamService | undefined;
      traceExportKeys: GatewayTraceExportKeyService | undefined;
      a2aTargets: GatewayA2aTargetService | undefined;
      ownCredentials: GatewayOwnCredentials | undefined;
    },
  ) {
    this.scopeResolution = scopeResolution;
    this.projects = projects;
    this.chRepo = chRepo;
    this.budgetDecisions = budgetDecisions;
    this.modelProviders = modelProviders;
    this.assembly = assembly;
    this.langyMirrorProjectId = langyMirrorProjectId;
    this.connectUpstream = connectUpstream;
    this.traceExportKeys = traceExportKeys;
    this.a2aTargets = a2aTargets;
    this.ownCredentialRouting = GatewayOwnCredentialRoutingService.create({
      ownCredentials,
      assembly,
    });
    this.dispatch = GatewayDispatchChainService.create({ scopeResolution, connectUpstream });
  }

  static create(input: {
    scopeResolution: GatewayScopeResolutionService;
    projects: ProjectApi;
    chRepo: GatewayBudgetSpendRepository | null;
    budgetDecisions: GatewayService;
    /** Model provider decrypts its own rows' keys; the gateway never holds that cipher. */
    modelProviders: GatewayCustomKeys;
    assembly: GatewayConfigAssembly;
    /** `LANGY_MIRROR_PROJECT_ID`; absent means nothing is mirrored. */
    langyMirrorProjectId?: string | undefined;
    connectUpstream?: GatewayConnectUpstreamService | undefined;
    /** Absent only in tests: the bundle then carries no export token. */
    traceExportKeys?: GatewayTraceExportKeyService | undefined;
    /** Absent only in tests: the bundle then carries no A2A targets. */
    a2aTargets?: GatewayA2aTargetService | undefined;
    /** Absent only in tests: a key with its own credential then dispatches to nothing. */
    ownCredentials?: GatewayOwnCredentials | undefined;
  }): GatewayConfigMaterialiserService {
    return new GatewayConfigMaterialiserService({
      scopeResolution: input.scopeResolution,
      projects: input.projects,
      chRepo: input.chRepo,
      budgetDecisions: input.budgetDecisions,
      modelProviders: input.modelProviders,
      assembly: input.assembly,
      langyMirrorProjectId: input.langyMirrorProjectId,
      connectUpstream: input.connectUpstream,
      traceExportKeys: input.traceExportKeys,
      a2aTargets: input.a2aTargets,
      ownCredentials: input.ownCredentials,
    });
  }

  /**
   * Version token for the bundle materialise would build for this key. It lives beside materialise
   * because it describes that output: the token must move whenever the bundle would differ, and
   * drifting apart is what lets a 304 confirm a stale bundle.
   */
  async versionToken(vk: VirtualKeyWithScopes): Promise<string> {
    const token = await this.assembly.versionToken(vk, await this.upstreamOf(vk.organizationId));
    const traceProject = await this.traceProjectOf(vk);
    const keyIds =
      traceProject && this.traceExportKeys
        ? await this.traceExportKeys.findKeyIds(traceProject.id)
        : [];
    const a2a = this.a2aTargets
      ? await this.a2aTargets.bundleFingerprint(this.a2aScopeOf(vk, traceProject))
      : "";
    const epoch = this.modelProviders.getGatewayKeysEpoch({ organizationId: vk.organizationId });
    const bindings = await this.privateEndpointsOf(vk.organizationId);
    const parts = [
      token,
      ...keyIds,
      ...(a2a ? [a2a] : []),
      ...(epoch ? [epoch] : []),
      ...privateEndpointsVersion(bindings),
    ];
    return [...parts, ...langwatchModelsVersionParts({ vkId: vk.id })].join(".");
  }

  /** The key's trace project as materialise resolves it; versionToken reads the same one. */
  private async traceProjectOf(vk: VirtualKeyWithScopes) {
    if (!vk.traceProjectId) return null;
    return this.projects.findTraceDestination(vk.traceProjectId);
  }

  /**
   * The A2A registry slice a key reads: org-wide targets, plus its trace project's own targets
   * when the key's scopes reach that project. The trace destination grants no access, and it
   * stays put when scopes move.
   */
  private a2aScopeOf(
    vk: VirtualKeyWithScopes,
    traceProject: { id: string; teamId: string } | null,
  ): {
    organizationId: string;
    projectId: string | null;
    virtualKeyId: string;
  } {
    const reached = traceProject && keyScopesReachProject({ vk, project: traceProject });
    return {
      organizationId: vk.organizationId,
      projectId: reached ? traceProject.id : null,
      virtualKeyId: vk.id,
    };
  }

  /** The organization's bound hostnames (ADR-203); the gateway pins model calls to them. */
  private privateEndpointsOf(organizationId: string): Promise<PrivateEndpointBindingWire[]> {
    return this.modelProviders.privateEndpointBindingsForOrganization({ organizationId });
  }

  /** The trace project's export token; never `Project.apiKey`. */
  private async traceExportToken(
    vk: VirtualKeyWithScopes,
    traceProject: { id: string } | null,
  ): Promise<string | null> {
    if (!traceProject || !this.traceExportKeys) return null;
    return this.traceExportKeys.tokenFor({
      organizationId: vk.organizationId,
      projectId: traceProject.id,
    });
  }

  /** The organization's hosted provider on a connected install, if licensing wrote one. */
  private async upstreamOf(organizationId: string): Promise<GatewayConnectUpstream | undefined> {
    if (!this.connectUpstream) return undefined;
    const [upstream] = await this.connectUpstream.findForOrganization(organizationId);
    return upstream;
  }

  /** The dispatch chain materialise ships for this key, for staff reads (ADR-202). */
  async dispatchChain(vk: VirtualKeyWithScopes): Promise<GatewayKeyDispatchChain> {
    return this.dispatch.dispatchChain(vk);
  }

  async materialise(vk: VirtualKeyWithScopes): Promise<GatewayConfigPayload> {
    const traceProject = await this.traceProjectOf(vk);
    const budgets = await this.applicableBudgets(vk, traceProject);
    const spendByBudgetId = await this.loadCurrentSpend(vk, budgets);
    const config = parseVirtualKeyConfig(vk.config);
    const routing = ownsProviderCredential(vk)
      ? await this.ownCredentialRouting.route(vk)
      : await this.scopeRouting(vk, config.providersAllowed);
    const { slots, exclusions } = routing;
    const policySides = resolvePolicySideOfBundle(vk, config, this.assembly);
    const { bundle, otlpToken, a2aTargets } = await this.persistedSlices(vk, traceProject, config);
    const privateEndpoints = await this.privateEndpointsOf(vk.organizationId);

    const payload: GatewayConfigPayload = {
      revision: vk.revision.toString(),
      vk_id: vk.id,
      status: vk.status === "ACTIVE" ? "active" : "revoked",
      display_prefix: vk.displayPrefix,
      organization_id: vk.organizationId,
      project_id: traceProject?.id ?? null,
      project_otlp_token: otlpToken,
      team_id: traceProject?.teamId ?? null,
      principal_id: vk.principalUserId,
      // ADR-061: only a Langy VK's calls are mirrored — the gen_ai span is the
      // one part of a Langy turn's trace the manager's relay never sees. Every
      // other VK resolves to skip, so ordinary customer traffic is never
      // duplicated into LangWatch's mirror project.
      langy_mirror_tier:
        vk.purpose === "LANGY" && traceProject?.id
          ? resolveLangyMirrorTier(
              { projectId: traceProject.id },
              { LANGY_MIRROR_PROJECT_ID: this.langyMirrorProjectId },
            )
          : "skip",
      trace_content: config.traceContent,
      providers: slots,
      fallback: {
        chain: slots.map((slot) => slot.id),
        // routing_mode NONE means the request never leaves the provider
        // that serves the model, so the attempt budget is one. Pinning it
        // here makes no-fallback real for gateways that predate the
        // routing_mode field instead of promising it in the UI only.
        max_attempts: vk.routingMode === "NONE" ? 1 : config.fallback.maxAttempts,
      },
      model_aliases: policySides.modelAliases,
      models_allowed: config.modelsAllowed ?? routing.modelsAllowed,
      providers_allowed: routing.providersAllowed,
      routing_mode: routingModeToWire(vk.routingMode),
      ...exclusions,
      cache: { mode: config.cache.mode, ttl_s: config.cache.ttlS },
      guardrails: bundle.guardrails.map(guardrailToWire),
      guardrail_attachments: bundle.attachments.map(guardrailAttachmentToWire),
      policy_rules: policySides.policyRules,
      rate_limits: {
        rpm: config.rateLimits.rpm,
        tpm: config.rateLimits.tpm,
        rpd: config.rateLimits.rpd,
      },
      budgets: budgets.map((resolved) => budgetToWire(resolved, spendByBudgetId)),
      cache_rules: bundle.cacheRules.map(cacheRuleToWire),
      a2a_targets: a2aTargets,
      metadata: config.metadata ?? {},
      vk_tags: config.metadata?.tags ?? [],
      expires_at: toExpiresAtWire(vk.expiresAt),
      ...privateEndpointsField(privateEndpoints),
    };
    return confineToLangwatchModels({ vkId: vk.id, payload });
  }

  /** Routing over the key's scope graph: the providers it reaches, then the hosted upstream. */
  private async scopeRouting(vk: VirtualKeyWithScopes, providersAllowed: string[] | null) {
    const eligibleProviders = await this.scopeResolution.eligibleModelProvidersForVk(vk);
    const { providers, exclusions } = await this.dispatch.dispatchAndExclusions(
      vk,
      eligibleProviders,
      providersAllowed,
    );
    const slots = await this.providerSlots({ organizationId: vk.organizationId, providers });
    return { slots, exclusions, providersAllowed, modelsAllowed: null };
  }

  /** The slices other Gateway services own: cache rules, guardrails, export token, A2A targets. */
  private async persistedSlices(
    vk: VirtualKeyWithScopes,
    traceProject: { id: string; teamId: string } | null,
    config: ReturnType<typeof parseVirtualKeyConfig>,
  ) {
    // The cache-rule bundle, the project's guardrail catalogue and the key's
    // surviving attachments come from the one Gateway service that owns those
    // tables, rather than from a second copy of each query living here.
    const bundle = await this.budgetDecisions.loadConfigurationPersistence({
      organizationId: vk.organizationId,
      traceProjectId: traceProject?.id ?? null,
      guardrailAttachments: config.guardrailAttachments.map((attachment) => ({
        direction: attachment.direction,
        guardrailIds: [...attachment.guardrailIds],
      })),
    });
    const otlpToken = await this.traceExportToken(vk, traceProject);
    const a2aTargets = this.a2aTargets
      ? await this.a2aTargets.bundleFor(this.a2aScopeOf(vk, traceProject))
      : [];
    return { bundle, otlpToken, a2aTargets };
  }

  /** Dispatch slots: the key's own providers with their credentials, then the upstream. */
  private async providerSlots({
    organizationId,
    providers,
  }: {
    organizationId: string;
    providers: ModelProvider[];
  }) {
    const upstream = await this.upstreamOf(organizationId);
    const readers = await Promise.all(providers.map((mp) => this.credentialReaderFor(mp)));
    const ownSlots = providers.map((mp, index) =>
      buildProviderSlot({
        mp,
        index,
        credentialReader: readers[index] ?? NO_KEYS,
        assembly: this.assembly,
      }),
    );
    // LangWatch goes last: a customer credential keeps serving the models it serves.
    return upstream
      ? [...ownSlots, GatewayConnectUpstreamService.providerSlot(upstream, ownSlots.length)]
      : ownSlots;
  }

  /**
   * One row's keys, decrypted by model provider. A synthesised platform row holds its bag in
   * plain; a row deleted mid-read or storing none reads as no keys, as main's decoder did.
   */
  private async credentialReaderFor(mp: ModelProvider): Promise<GatewayModelProviderCredentials> {
    if (mp.id.startsWith(PLATFORM_PROVIDER_ID_PREFIX)) return PLAIN_KEYS;
    try {
      const { customKeys } = await this.modelProviders.getGatewayCustomKeys({
        modelProviderId: mp.id,
      });
      return { readCustomKeys: () => customKeys };
    } catch (error) {
      if (error instanceof ModelProviderCustomKeysMissingError) return NO_KEYS;
      if (error instanceof ModelProviderNotFoundError) return NO_KEYS;
      throw error;
    }
  }

  /**
   * ClickHouse spend, falling back to the Postgres column when ClickHouse is not wired or slower
   * than CONFIG_SPEND_READ_TIMEOUT_MS. Tenants are every project in the key's org, so org, team
   * and principal budgets see rows under whichever project emitted the trace.
   */
  private async loadCurrentSpend(
    vk: VirtualKeyWithScopes,
    budgets: GatewayResolvedBudget[],
  ): Promise<Map<string, string>> {
    if (this.chRepo === null || budgets.length === 0) {
      return new Map();
    }

    try {
      const tenantIds = await this.budgetDecisions.listSpendTenantIds(vk.organizationId);
      if (tenantIds.length === 0) {
        return new Map();
      }

      // Read each budget's spend from its RESOLVED bucket, exactly. The
      // bundle enforces this key's buckets, so the figure must be the
      // bucket's own: a GROUP budget read from the raw row would prefix-sum
      // every member's bucket, and the gateway would then cap each member
      // at what the whole group spent together.
      const deadline = AbortSignal.timeout(CONFIG_SPEND_READ_TIMEOUT_MS);
      const read = this.chRepo.findSpendForBudgetsAcrossTenantsUntil({
        tenantIds,
        budgets: budgets
          // Templates have no single bucket to read; their per-user spend
          // is fetched request-side through the bucket-spend endpoint.
          .filter((r) => r.budget.scopeType !== "ATTRIBUTED_USER")
          .map((r) => ({
            budgetId: r.budget.id,
            scope: r.budget.scopeType,
            scopeId: r.bucketScopeId,
            window: r.budget.window,
            match: "exact" as const,
            periodFloorMs: computeBudgetPeriodFloorMs(r.budget),
          })),
        signal: deadline,
      });
      const spends = await settleBefore({ work: read, signal: deadline });
      const out = new Map<string, string>();
      for (const s of spends) {
        out.set(s.budgetId, s.spentUsd);
      }

      return out;
    } catch (error) {
      logger.warn(
        { virtualKeyId: vk.id, error },
        "gateway config spend read failed; shipping the stored spend instead",
      );
      return new Map();
    }
  }

  /**
   * Every budget applying to this key: org and key scopes always; team and project only when a
   * trace project resolves; principal and per-member group only when the key carries a principal.
   * Scope semantics live in the shared resolver the request-time check also calls.
   */
  private async applicableBudgets(
    vk: VirtualKeyWithScopes,
    traceProject: { id: string; teamId: string } | null,
  ): Promise<GatewayResolvedBudget[]> {
    return this.budgetDecisions.resolveApplicableBudgets({
      organizationId: vk.organizationId,
      virtualKeyId: vk.id,
      teamId: traceProject?.teamId ?? null,
      projectId: traceProject?.id ?? null,
      principalUserId: vk.principalUserId,
    });
  }
}

// Resolves the policy-side of the bundle (model aliases + rules) from the
// VK's RoutingPolicy when present, else the VK config defaults — legacy VK
// config keys are stripped post bug-7 step (iv), so the fallback is always
// empty and the RP read becomes source of truth once routingPolicyId is set.
// Empty-rules normalize to the wire-contracted shape regardless of DB content.

/** Resolves with `work`, or rejects with the signal's reason once it aborts. */
async function settleBefore<T>({
  work,
  signal,
}: {
  work: Promise<T>;
  signal: AbortSignal;
}): Promise<T> {
  // A late rejection from abandoned work has nobody waiting for it.
  work.catch(() => undefined);
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * The bindings' share of the ETag: none adds nothing, so a bundle without bindings keeps the
 * token it had. Any change to a hostname, address or port moves it, and the gateway refetches.
 */
function privateEndpointsVersion(bindings: readonly PrivateEndpointBindingWire[]): string[] {
  if (bindings.length === 0) return [];
  const digest = createHash("sha256")
    .update(JSON.stringify(privateEndpointsField(bindings)))
    .digest("base64url");
  return [`pe-${digest.slice(0, 16)}`];
}
