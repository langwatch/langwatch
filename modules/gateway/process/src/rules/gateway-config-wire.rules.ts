import { createHash } from "node:crypto";

import {
  type GatewayA2aTargetWire,
  type LangwatchModelList,
  type GatewayConnectUpstream,
  parseVirtualKeyConfig,
  type GatewayBudget,
  type ModelProvider,
  type VirtualKey,
  type VirtualKeyWithScopes,
  type VirtualKeyTraceContent,
  type GatewayCacheRuleResource,
  type GatewayConfigGuardrailAttachment,
  type GatewayGuardrailBundleEntry,
  type GatewayMoney,
  type GatewayResolvedBudget,
  effectiveBudgetPeriod,
  type GatewayBudgetResource,
} from "@langwatch/gateway-contract";
/**
 * The wire shapes the Go data plane reads, and the pure mapping from control-plane rows onto them.
 * Nothing here reads a store: a materialisation gathers the rows, and this decides what each one
 * looks like in the bundle.
 */
import type { LangyMirrorTier } from "@langwatch/langy-contract";
import {
  LANGWATCH_HOSTED_MODELS,
  type LangWatchHostedModel,
  modelProviders,
  type PrivateEndpointBindingWire,
} from "@langwatch/model-provider-contract";
import { type Instant, toDate } from "@langwatch/time";

import { keyScopesReachProject } from "./gateway-a2a-target.rules.ts";

type GuardrailWire = {
  id: string;
  name: string;
  evaluator_id: string;
  evaluator_slug: string | null;
  direction: "pre" | "post" | "stream_chunk";
  failure_mode: "fail_open" | "fail_closed";
  /** After the model call: whether the gateway sends the request with the reply. */
  reads_request: boolean;
  /** On a streamed chunk: whether the gateway holds the answer and has it checked whole. */
  checks_whole_answer: boolean;
};

type GuardrailAttachmentWire = {
  direction: "pre" | "post" | "stream_chunk";
  guardrail_ids: string[];
};

export type ProviderSlot = {
  /**
   * ModelProvider.id — the Go gateway keys credentials on this directly
   * post-collapse (was the GPC id pre-collapse; one-to-one fold means
   * the wire name `id` stays the same).
   */
  id: string;
  slot: string;
  type: string;
  /**
   * Opaque per-provider credentials blob, matching the Go gateway's key shape for each provider
   * type: an API key for the direct vendors, plus endpoint and version for Azure, the access pair
   * and region for Bedrock, and project and credentials for Vertex. Decrypted from the row.
   */
  credentials: Record<string, unknown>;
  base_url?: string;
  region?: string;
  deployment_map?: Record<string, string>;
  /**
   * Operator-chosen routing handle for this provider row: a caller writes it where a provider
   * family goes to reach this instance rather than whichever the key's chain order reaches first.
   * Absent when the operator set none.
   */
  handle?: string;
  /**
   * What this provider declares it serves, for routing a bare model name to its owner. Absent
   * means it said nothing, not that it serves nothing: authorization stays with the allowed models.
   */
  models?: string[];
  config: Record<string, unknown>;
};

/**
 * A provider row the gateway will not dispatch to, named so a request-time block can say why. The
 * type travels alongside the row id, since the gateway matches a resolved request by provider kind
 * and these rows are absent from the dispatch list.
 */
export type ProviderExclusionWire = {
  id: string;
  type: string;
  /**
   * The dropped row's routing handle, carried so a request naming it is told
   * which of the key's settings dropped the provider instead of being told the
   * operator's own handle means nothing.
   */
  handle?: string;
};

export type GatewayConfigPayload = {
  revision: string;
  vk_id: string;
  status: "active" | "revoked";
  display_prefix: string;
  organization_id: string;
  /**
   * The trace destination fields populate when the key has a single project scope, or the org has
   * an internal governance project that team- and org-scoped keys route traces to. Null for older
   * self-hosted orgs, where the gateway skips span export rather than failing the config fetch.
   */
  project_id: string | null;
  project_otlp_token: string | null;
  team_id: string | null;
  principal_id: string | null;
  providers: ProviderSlot[];
  /**
   * `chain` is the ordered provider slots; `max_attempts` bounds the walk.
   * Which failures walk it is decided by the gateway from the real upstream
   * outcome, never per key.
   */
  fallback: {
    chain: string[];
    max_attempts: number;
  };
  model_aliases: Record<string, string>;
  models_allowed: string[] | null;
  /**
   * Explicit provider allowlist. Null means every provider the key can reach through its scope
   * graph, now and in future, so a provider added next month is usable unedited. A list narrows to
   * those ids, and ships so the gateway can say why a model is unavailable.
   */
  providers_allowed: string[] | null;
  /**
   * How the key behaves when its provider fails: no failover, walking every eligible provider, or
   * letting the linked routing policy decide.
   */
  routing_mode: "none" | "fallback_all" | "policy";
  /**
   * Providers a request could resolve to but the gateway will not dispatch to, split by why and
   * each carrying the id and type the dispatch list uses: one dropped by the routing policy, the
   * other outside the allowlist. Absent from both and from the dispatch list means unreachable.
   */
  routing_excluded_providers: ProviderExclusionWire[];
  access_excluded_providers: ProviderExclusionWire[];
  /**
   * Display name of the key's routing policy, used to name the routing-block
   * reason. Null when the key is not on a routing policy.
   */
  routing_policy_name: string | null;
  cache: { mode: "respect" | "force" | "disable"; ttl_s: number };
  // Flat per-project guardrail catalog the VK is allowed to reference.
  // The Go dispatcher looks up entries by id from guardrail_attachments
  // and invokes them per direction.
  guardrails: GuardrailWire[];
  guardrail_attachments: GuardrailAttachmentWire[];
  policy_rules: {
    tools: { deny: string[]; allow: string[] | null };
    mcp: { deny: string[]; allow: string[] | null };
    urls: { deny: string[]; allow: string[] | null };
    models: { deny: string[]; allow: string[] | null };
  };
  rate_limits: {
    rpm: number | null;
    tpm: number | null;
    rpd: number | null;
  };
  budgets: {
    id: string;
    scope:
      | "organization"
      | "team"
      | "project"
      | "virtual_key"
      | "principal"
      | "group"
      | "attributed_user";
    /**
     * The bucket spend accumulates under. Equal to the budget's target for
     * every scope except "group", where it is `<groupId>:<userId>` so each
     * member of a group gets their own allowance.
     */
    scope_id: string;
    /** Only set for "group": the member this bucket belongs to. */
    principal_id?: string;
    /**
     * Only set for an attributed-user budget, where the entry is a template carrying the per-window
     * limit for each distinct end user on this anchor. The scope id stays the anchor: per-user
     * spend is unbounded cardinality, so the gateway fetches the request's bucket on demand.
     */
    per_user?: true;
    /**
     * Provider filter. Null means the budget counts every dispatch; set, it counts and constrains
     * only dispatches to that provider, so a breach removes that provider from the chain instead
     * of blocking the whole request.
     */
    provider_key: string | null;
    window: string;
    limit_micro_usd: number;
    spent_micro_usd: number;
    resets_at: number;
    on_breach: "block" | "warn";
  }[];
  /** A2A targets the key may call through `/a2a/{name}`, upstream headers in the clear. */
  a2a_targets: GatewayA2aTargetWire[];
  cache_rules: {
    id: string;
    priority: number;
    matchers: {
      vk_id?: string;
      vk_tags?: string[];
      vk_prefix?: string;
      principal_id?: string;
      model?: string;
      request_metadata?: Record<string, string>;
    };
    action: {
      mode: "respect" | "force" | "disable";
      ttl?: number;
      salt?: string;
    };
  }[];
  /**
   * ADR-061 mirror tier. Present and non-skip only for Langy virtual keys, so the gateway never
   * mirrors ordinary customer traffic. Read here rather than from a client header to decide
   * whether to duplicate the span into the mirror project.
   */
  langy_mirror_tier: LangyMirrorTier;
  /** The key's trace content; `structural` leaves message bodies off its spans. */
  trace_content: VirtualKeyTraceContent;
  metadata: Record<string, unknown>;
  // The VK's operator-assigned tags, lifted from config.metadata.tags.
  // The gateway stamps them on customer spans as langwatch.labels (Trace
  // Explorer "Label" filter) and matches cache-rule vk_tags against them.
  vk_tags: string[];
  /**
   * The key's expiry in unix seconds, null if never, always present so the gateway can tell an
   * explicit null from a field an older control plane never sent. It also travels on the auth
   * token; carrying it here bounds how long a stale value can be held, since the ETag moves.
   */
  expires_at: number | null;
  /** A managed model key's LangWatch models (Go config_wire.go); absent for any other key. */
  hosted_models?: HostedModelWire[];
  /**
   * The organization's hostnames bound to its private model endpoints (ADR-203), absent when it
   * bound none. The gateway dials these addresses for a bound host and never resolves the name.
   */
  private_endpoints?: PrivateEndpointBindingWire[];
};

type BundlePolicyRules = GatewayConfigPayload["policy_rules"];

const EMPTY_POLICY_RULE_DIM = {
  deny: [] as string[],
  allow: null as string[] | null,
};

function emptyPolicyRules(): BundlePolicyRules {
  return {
    tools: { ...EMPTY_POLICY_RULE_DIM },
    mcp: { ...EMPTY_POLICY_RULE_DIM },
    urls: { ...EMPTY_POLICY_RULE_DIM },
    models: { ...EMPTY_POLICY_RULE_DIM },
  };
}

function mergePolicyDim(raw: unknown): {
  deny: string[];
  allow: string[] | null;
} {
  if (!raw || typeof raw !== "object") {
    return { ...EMPTY_POLICY_RULE_DIM };
  }

  const r = raw as { deny?: unknown; allow?: unknown };
  const deny = Array.isArray(r.deny)
    ? r.deny.filter((x): x is string => typeof x === "string")
    : [];
  const allow = Array.isArray(r.allow)
    ? r.allow.filter((x): x is string => typeof x === "string")
    : null;

  return { deny, allow };
}

function normalisePolicyRules(raw: unknown): BundlePolicyRules {
  if (!raw || typeof raw !== "object") {
    return emptyPolicyRules();
  }

  const r = raw as Record<string, unknown>;

  return {
    tools: mergePolicyDim(r.tools),
    mcp: mergePolicyDim(r.mcp),
    urls: mergePolicyDim(r.urls),
    models: mergePolicyDim(r.models),
  };
}

export function resolvePolicySideOfBundle(
  vk: VirtualKeyWithScopes,
  _config: ReturnType<typeof parseVirtualKeyConfig>,
  assembly: GatewayConfigAssembly,
): {
  modelAliases: Record<string, string>;
  policyRules: BundlePolicyRules;
} {
  const rp = vk.routingPolicy;
  if (!rp) {
    return { modelAliases: {}, policyRules: emptyPolicyRules() };
  }

  const aliasesRaw = rp.modelAliases;
  const aliases: Record<string, string> =
    aliasesRaw && typeof aliasesRaw === "object" && !Array.isArray(aliasesRaw)
      ? Object.fromEntries(
          Object.entries(aliasesRaw as Record<string, unknown>).filter(
            ([, v]) => typeof v === "string",
          ) as [string, string][],
        )
      : {};

  return {
    modelAliases: assembly.withTierFallthrough({
      aliases,
      defaultModel: rp.defaultModel,
    }),
    policyRules: normalisePolicyRules(rp.policyRules),
  };
}

/**
 * Providers whose saved base URL the gateway consumes (mapProvider in bifrost.go): "custom" and
 * "openai" take Bifrost's VLLM adapter, "anthropic" a derived provider for self-hosted
 * /v1/messages, "mistral" replaces its EU default endpoint, "elevenlabs" pins realtime residency.
 */
const BASE_URL_PROVIDERS = ["custom", "openai", "anthropic", "mistral", "elevenlabs"] as const;

function isBaseUrlProvider(provider: string): provider is (typeof BASE_URL_PROVIDERS)[number] {
  return (BASE_URL_PROVIDERS as readonly string[]).includes(provider);
}

export function buildProviderSlot({
  mp,
  index,
  credentialReader,
  assembly,
}: {
  mp: ModelProvider;
  index: number;
  credentialReader: GatewayModelProviderCredentials;
  assembly: GatewayConfigAssembly;
}): ProviderSlot {
  const credentials = assembly.buildCredentials(mp, credentialReader);
  const customKeys = credentialReader.readCustomKeys(mp.customKeys);
  const endpointKey = isBaseUrlProvider(mp.provider)
    ? modelProviders[mp.provider].endpointKey
    : undefined;
  const registryBaseURL = endpointKey ? pickString(customKeys, endpointKey) : undefined;
  const baseURL =
    pickString(customKeys, "base_url") ?? pickString(customKeys, "BASE_URL") ?? registryBaseURL;
  const region = pickString(credentials, "region");
  const deploymentMap = mp.deploymentMapping
    ? (mp.deploymentMapping as Record<string, string>)
    : undefined;

  return {
    id: mp.id,
    slot: index === 0 ? "primary" : `fallback_${index}`,
    type: mp.provider,
    credentials,
    ...(baseURL ? { base_url: baseURL } : {}),
    ...(region ? { region } : {}),
    ...(deploymentMap ? { deployment_map: deploymentMap } : {}),
    ...routingWire({ mp, assembly }),
    config: buildProviderConfig(mp),
  };
}

/**
 * Routing half of a provider slot: the handle addressing this exact instance, and the models it
 * declares served. Both absent, rather than empty, means there is nothing to say — read as said
 * nothing, not serves nothing.
 */
function routingWire({
  mp,
  assembly,
}: {
  mp: ModelProvider;
  assembly: GatewayConfigAssembly;
}): Pick<ProviderSlot, "handle" | "models"> {
  const models = assembly.findDeclaredModelsForProvider(mp);

  return {
    ...(mp.routingHandle ? { handle: mp.routingHandle } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
}

function pickString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];

  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function buildProviderConfig(mp: ModelProvider): Record<string, unknown> {
  const gatewayExtras = (mp.providerConfig ?? {}) as Record<string, unknown>;

  return {
    rate_limit: {
      rpm: mp.rateLimitRpm,
      tpm: mp.rateLimitTpm,
      rpd: mp.rateLimitRpd,
    },
    health: {
      status: mp.healthStatus.toLowerCase(),
      circuit_opened_at: mp.circuitOpenedAt ? toDate(mp.circuitOpenedAt).toISOString() : null,
    },
    ...(mp.extraHeaders ? { extra_headers: mp.extraHeaders as Record<string, unknown> } : {}),
    ...gatewayExtras,
  };
}

function scopeToWire(
  scope: GatewayBudget["scopeType"],
): GatewayConfigPayload["budgets"][number]["scope"] {
  switch (scope) {
    case "ORGANIZATION":
      return "organization";
    case "TEAM":
      return "team";
    case "PROJECT":
      return "project";
    case "VIRTUAL_KEY":
      return "virtual_key";
    case "PRINCIPAL":
      return "principal";
    case "GROUP":
      return "group";
    case "ATTRIBUTED_USER":
      return "attributed_user";
  }
}

export function routingModeToWire(
  mode: VirtualKey["routingMode"],
): GatewayConfigPayload["routing_mode"] {
  switch (mode) {
    case "NONE":
      return "none";
    case "FALLBACK_ALL":
      return "fallback_all";
    case "POLICY":
      return "policy";
  }
}

export function providerExclusionWire(mp: ModelProvider): ProviderExclusionWire {
  return {
    id: mp.id,
    type: mp.provider,
    ...(mp.routingHandle ? { handle: mp.routingHandle } : {}),
  };
}

/**
 * The key's expiration as the gateway reads it: unix seconds, matching the token claim, and null
 * if never. Milliseconds would put the date tens of thousands of years out and lift the expiry cap
 * off the key.
 */
export function toExpiresAtWire(expiresAt: Instant | null): number | null {
  return expiresAt ? Math.floor(expiresAt.epochMilliseconds / 1000) : null;
}

/**
 * Splits the scope-reachable providers the dispatch chain drops into the two reasons named at
 * request time: the routing policy dropped it, or provider access did. A dispatching provider is
 * in neither list.
 */
export function providerExclusions({
  scopeReachable,
  eligibleProviders,
  allowed,
}: {
  scopeReachable: ModelProvider[];
  eligibleProviders: ModelProvider[];
  allowed: string[] | null;
}): { routingExcluded: ModelProvider[]; accessExcluded: ModelProvider[] } {
  const dispatchIds = eligibleProviders.map((mp) => mp.id);
  const routingExcluded = scopeReachable.filter(
    (mp) => (!allowed || allowed.includes(mp.id)) && !dispatchIds.includes(mp.id),
  );
  const accessExcluded = allowed ? scopeReachable.filter((mp) => !allowed.includes(mp.id)) : [];

  return { routingExcluded, accessExcluded };
}

type BudgetWire = GatewayConfigPayload["budgets"][number];

/**
 * Current-period figure the bundle ships for one budget. Templates carry no aggregate, spend being
 * per end-user bucket and fetched on demand; every other scope takes the ClickHouse rollup when
 * loaded and the Postgres column when not.
 */
function budgetSpentMicroUSD(
  budget: GatewayBudgetResource,
  spendByBudgetId: Map<string, string>,
): number {
  if (budget.scopeType === "ATTRIBUTED_USER") {
    return 0;
  }

  const rollup = spendByBudgetId.get(budget.id);

  return rollup === undefined
    ? decimalToMicroUSD(budget.spentUsd)
    : decimalUSDStringToMicroUSD(rollup);
}

export function budgetToWire(
  { budget: b, bucketScopeId, principalUserId }: GatewayResolvedBudget,
  spendByBudgetId: Map<string, string>,
): BudgetWire {
  return {
    id: b.id,
    scope: scopeToWire(b.scopeType),
    scope_id: bucketScopeId,
    ...(principalUserId ? { principal_id: principalUserId } : {}),
    ...(b.scopeType === "ATTRIBUTED_USER" ? { per_user: true as const } : {}),
    provider_key: b.providerKey,
    window: b.window.toLowerCase(),
    limit_micro_usd: decimalToMicroUSD(b.limitUsd),
    spent_micro_usd: budgetSpentMicroUSD(b, spendByBudgetId),
    // The boundary this budget is actually heading for, not the stored
    // column, which only moves at create and at an explicit reset.
    resets_at: Math.floor(effectiveBudgetPeriod(b).resetsAt.epochMilliseconds / 1000),
    on_breach: b.onBreach === "BLOCK" ? "block" : "warn",
  };
}

type CacheRuleWire = GatewayConfigPayload["cache_rules"][number];

export function cacheRuleToWire(rule: GatewayCacheRuleResource): CacheRuleWire {
  return {
    id: rule.id,
    priority: rule.priority,
    matchers: rule.matchers,
    action: rule.action,
  };
}

export function guardrailToWire(entry: GatewayGuardrailBundleEntry): GuardrailWire {
  return {
    id: entry.id,
    name: entry.name,
    evaluator_id: entry.evaluatorId,
    evaluator_slug: entry.evaluatorSlug,
    direction: entry.direction,
    failure_mode: entry.failureMode,
    reads_request: entry.readsRequest,
    checks_whole_answer: entry.checksWholeAnswer,
  };
}

export function guardrailAttachmentToWire(
  attachment: GatewayConfigGuardrailAttachment,
): GuardrailAttachmentWire {
  return { direction: attachment.direction, guardrail_ids: attachment.guardrailIds };
}

/**
 * `GatewayMoney` is the contract's database-library-free decimal: it answers
 * its exact value as a string and nothing more, so the conversion goes through
 * the same string parse the ClickHouse rollup takes.
 */
function decimalToMicroUSD(d: GatewayMoney): number {
  return decimalUSDStringToMicroUSD(d.toString());
}

function decimalUSDStringToMicroUSD(s: string): number {
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) {
    return 0;
  }

  return Math.round(n * 1_000_000);
}

/**
 * What the gateway bundle is assembled from besides the materialiser's own
 * logic: the version token, tier fallthrough, and a provider's model
 * catalog. A port because each reads something outside the service.
 */
export interface GatewayConfigAssembly {
  /** The `ETag` for one key's bundle, moved by a hosted provider slot as much as by the key. */
  versionToken(
    virtualKey: VirtualKeyWithScopes,
    connectUpstream?: GatewayConnectUpstream,
  ): Promise<string>;

  /** The alias map the gateway receives, reserved tiers filled in. */
  withTierFallthrough(input: {
    aliases: Record<string, string>;
    defaultModel: string | null;
  }): Record<string, string>;

  /** The models a provider row declares; empty when it declares none. */
  findDeclaredModelsForProvider(modelProvider: {
    provider: string;
    customModels: unknown;
    customEmbeddingsModels: unknown;
  }): string[];

  /** One provider row's decrypted credentials, in the gateway's wire shape. */
  buildCredentials(
    modelProvider: ModelProvider,
    credentialReader: GatewayModelProviderCredentials,
  ): Record<string, unknown>;
}

/**
 * Reads a model provider's stored custom keys, encrypted at rest with a
 * cipher the Model Provider feature owns — a gateway package may not depend
 * on another feature's server package directly, hence this port.
 */
export interface GatewayModelProviderCredentials {
  readCustomKeys(stored: unknown): Record<string, unknown>;
}

const LANGWATCH_MODELS_KEY_PREFIX = "lwm_";

/** The project's own managed model key id (ruling 8), so concurrent first resolves meet on it. */
export function langwatchModelsKeyIdFor(projectId: string): string {
  return `${LANGWATCH_MODELS_KEY_PREFIX}${projectId}`;
}

/** Whether a virtual key is a project's managed model key, which carries `hosted_models`. */
export function isLangwatchModelsKeyId(id: string): boolean {
  return id.startsWith(LANGWATCH_MODELS_KEY_PREFIX);
}

/** The key a LangWatch models call charges: any virtual key, a licence's too (ADR-271). */
export function spendKeyOf(id: string): { virtualKeyId?: string } {
  return isLangwatchModelsKeyId(id) ? {} : { virtualKeyId: id };
}

/** One LangWatch model a models-only key may call, as the gateway lists and prices it. */
type HostedModelWire = {
  id: string;
  aliases: string[];
  owned_by: "langwatch";
  pricing:
    | {
        input_per_1m_tokens_usd: number;
        output_per_1m_tokens_usd: number;
        is_average: boolean;
        pricing_version?: string;
        tiers?: HostedPriceTierWire[];
      }
    | { per_1m_characters_usd: number; is_average: false };
};

/** The config payload rows a managed model key carries; models-only is a resolve-key claim. */
type LangwatchModelsBundleWire = {
  hosted_models: HostedModelWire[];
};

/** The LangWatch models offered on the gateway, each priced as listed; a 0 price stays 0. */
export function langwatchModelsBundleWire({
  models,
}: {
  models: readonly LangWatchHostedModel[];
}): LangwatchModelsBundleWire {
  return {
    hosted_models: models
      .filter((model) => model.offeredOnGateway)
      .map((model) => ({
        id: model.id,
        aliases: [...model.aliases],
        owned_by: "langwatch",
        pricing: hostedPricingWire(model),
      })),
  };
}

/** The offered models as the gateway's `/v1/models` lists them, for a caller it cannot take. */
export function langwatchModelListWire({
  models,
}: {
  models: readonly LangWatchHostedModel[];
}): LangwatchModelList {
  return {
    object: "list",
    data: langwatchModelsBundleWire({ models }).hosted_models.map(({ id, owned_by, pricing }) => ({
      id,
      object: "model" as const,
      created: 0 as const,
      owned_by,
      pricing,
    })),
  };
}

/** One listed step of a tiered price, as the gateway reads it. */
type HostedPriceTierWire = {
  below_input_tokens?: number;
  input_per_1m_tokens_usd: number;
  pricing_version?: string;
  charged_from?: string;
};

/**
 * A listed price as the gateway reads it. A tiered one keeps its first step as the flat input
 * price, so a gateway that reads no tiers lists that (ADR-004 in instant-eval-judge).
 */
function hostedPricingWire({ listedPrice }: LangWatchHostedModel): HostedModelWire["pricing"] {
  if (listedPrice.unit === "characters") {
    return { per_1m_characters_usd: listedPrice.usdPer1M, is_average: false };
  }
  return {
    input_per_1m_tokens_usd: listedPrice.inputUsdPer1M,
    output_per_1m_tokens_usd: listedPrice.outputUsdPer1M,
    is_average: listedPrice.isAverage,
    ...(listedPrice.routePricingVersion
      ? { pricing_version: listedPrice.routePricingVersion }
      : {}),
    ...(listedPrice.tiers ? { tiers: listedPrice.tiers.map(hostedPriceTierWire) } : {}),
  };
}

function hostedPriceTierWire(
  tier: NonNullable<
    Extract<LangWatchHostedModel["listedPrice"], { unit: "tokens" }>["tiers"]
  >[number],
): HostedPriceTierWire {
  return {
    ...(tier.belowInputTokens === undefined ? {} : { below_input_tokens: tier.belowInputTokens }),
    input_per_1m_tokens_usd: tier.inputUsdPer1M,
    ...(tier.routePricingVersion ? { pricing_version: tier.routePricingVersion } : {}),
    ...(tier.chargedFrom ? { charged_from: tier.chargedFrom } : {}),
  };
}

/** A LangWatch models key dispatches to no provider of its project, so none is excluded either. */
export const NO_PROVIDER_EXCLUSIONS = {
  routing_excluded_providers: [],
  access_excluded_providers: [],
  routing_policy_name: null,
} as const satisfies Pick<
  GatewayConfigPayload,
  "routing_excluded_providers" | "access_excluded_providers" | "routing_policy_name"
>;

/**
 * A key's bundle as it may serve: a LangWatch models key gets the hosted models and none of its
 * project's provider credentials or agent targets (ruling 2), keeping its budgets; a customer key
 * with LangWatch models on, or an entitled licence key, gets its jobs beside its own reach.
 */
export function confineToLangwatchModels({
  vk,
  traceProject,
  licensed,
  payload,
}: ServedKey & { payload: GatewayConfigPayload }): GatewayConfigPayload {
  if (!isLangwatchModelsKeyId(vk.id)) {
    const models = servedLangwatchModels({ vk, traceProject, licensed });
    return models.length === 0 ? payload : { ...payload, ...langwatchModelsBundleWire({ models }) };
  }
  return {
    ...payload,
    ...langwatchModelsBundleWire({ models: LANGWATCH_HOSTED_MODELS }),
    ...NO_PROVIDER_EXCLUSIONS,
    providers: [],
    fallback: { ...payload.fallback, chain: [] },
    a2a_targets: [],
  };
}

/** A key, the trace project materialise resolved, and whether its licence names managed models. */
type ServedKey = {
  vk: VirtualKeyWithScopes;
  traceProject: { id: string; teamId: string } | null;
  licensed: boolean;
};

/**
 * The jobs each kind of key calls: a customer key System One and Decisions only (ADR-270 decision
 * 5); a licence key those and Judge, never PII, which runs in the install's cluster (ADR-271).
 */
const SERVED_JOBS = {
  none: [],
  customer: ["instant", "evals"],
  licence: ["instant", "evals", "judge"],
} as const satisfies Record<string, readonly LangWatchHostedModel["job"][]>;

/** Which jobs a key serves: LangWatch models switched on, or an entitled licence (ADR-270, 271). */
function servedKind({ vk, licensed }: ServedKey): keyof typeof SERVED_JOBS {
  if (vk.purpose === "CONNECT") return licensed ? "licence" : "none";
  return parseVirtualKeyConfig(vk.config).langwatchModels ? "customer" : "none";
}

/** The LangWatch models a key serves, carried by a trace project the key reaches. */
function servedLangwatchModels(key: ServedKey): readonly LangWatchHostedModel[] {
  if (isLangwatchModelsKeyId(key.vk.id)) return LANGWATCH_HOSTED_MODELS;
  const jobs: readonly LangWatchHostedModel["job"][] = SERVED_JOBS[servedKind(key)];
  if (jobs.length === 0 || !key.traceProject) return [];
  if (!keyScopesReachProject({ vk: key.vk, project: key.traceProject })) return [];
  return LANGWATCH_HOSTED_MODELS.filter((model) => jobs.includes(model.job));
}

/** A LangWatch models key's extra version part: its served list, so a changed price moves it. */
export function langwatchModelsVersionParts(key: ServedKey): string[] {
  const models = servedLangwatchModels(key);
  if (models.length === 0) return [];
  const served = JSON.stringify(langwatchModelsBundleWire({ models }));
  return [createHash("sha256").update(served).digest("hex").slice(0, 16)];
}

/** A stored credential's key bag: a plain object, never an array or null. */
export function isKeyBag(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
