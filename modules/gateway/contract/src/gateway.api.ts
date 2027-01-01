import type { RestIdentity } from "@langwatch/api/hosting/door";
/**
 * The AI Gateway's portable capability: operations a process's own doors
 * call, plus the one budget-resolution read the spend graph makes. Replaces
 * the abstract `GatewayService` — an interface plus its token, not a class.
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import { moduleApi } from "@langwatch/module";
import type { Instant } from "@langwatch/time";
import type { z } from "zod";

import type {
  ArchiveGatewayBudgetInput,
  CreateGatewayBudgetInput,
  GatewayBudgetChangeInput,
  GatewayBudgetCheckInput,
  GatewayBudgetCheckResult,
  GatewayBudgetDebitRow,
  GatewayBudgetDetail,
  GatewayBudgetUnreportedSessions,
  GatewayBudgetListWithHealth,
  GatewayBudgetPageWithHealth,
  GatewayBudgetResolutionTarget,
  GatewayBudgetResource,
  GatewayBudgetScopeTarget,
  GatewayResolvedBudget,
  ResetGatewayBudgetInput,
  UpdateGatewayBudgetInput,
  GatewayApplicableBudget,
  GatewayVirtualKeyDirectBudget,
  GatewayBudgetHealth,
  GatewayBudgetScopeReachResult,
} from "./features/budget/gateway.budget.ts";
import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetCheckInput,
} from "./features/budget/online-evaluation-budget.ts";
import type {
  GatewayPrincipalDailySpend,
  GatewayPrincipalModelSpend,
  GatewayPrincipalSpendSummary,
  GatewayPrincipalSpendWindow,
} from "./features/spend/gateway-principal-spend.ts";
import type {
  GatewayPricedSpend,
  GatewayPricedSpendResult,
  GatewayProviderUsage,
  GatewayProviderUsageResult,
  SpendEventRow,
  SpendEventStatus,
  SpendFilters,
  SpendUsage,
} from "./features/spend/gateway-spend.schemas.ts";
import type {
  CreateGatewayA2aTargetInput,
  GatewayA2aTargetDto,
  SetGatewayA2aTargetBlockedInput,
  SetProjectGatewayA2aTargetBlockedInput,
  UpdateGatewayA2aTargetInput,
  UpdateProjectGatewayA2aTargetInput,
} from "./gateway-a2a-target.ts";
import type {
  ArchiveGatewayCacheRuleInput,
  CreateGatewayCacheRuleInput,
  GatewayCacheRuleResource,
  UpdateGatewayCacheRuleInput,
  GatewayCacheRuleCursor,
} from "./gateway-cache-rule.ts";
import type {
  ArchiveGatewayGuardrailInput,
  CreateGatewayGuardrailInput,
  GatewayGuardrailEvaluator,
  GatewayGuardrailResource,
  ListedGatewayGuardrail,
  UpdateGatewayGuardrailInput,
} from "./gateway-guardrail.ts";
import type { GatewayInternalSpendCommandRecord } from "./gateway-internal.schemas.ts";
import type {
  GatewayAuthorizedKeyCaller,
  GatewayAuthorizedVirtualKeyCaller,
  GatewayCredentialRequester,
  GatewayKeyCaller,
  GatewayVirtualKeyCaller,
  gatewayRequestCredentialSchema,
  LangwatchModelList,
} from "./gateway-platform.schemas.ts";
import type { GatewayDeploymentAddresses } from "./gateway.config.ts";
import type {
  GatewayPersonalBudget,
  GatewaySpendEventPage,
  GatewayLangWatchModelsUsage,
  GatewayUsageSummary,
  GatewayVirtualKeyUsageSummary,
  VirtualKeyCamelDtoResponse,
  VirtualKeySpendThisMonth,
} from "./gateway.responses.ts";
import type {
  GatewayVirtualKeyRecord,
  GatewayVirtualKeyScope,
  VirtualKeyPurpose,
  VirtualKeyRoutingMode,
  VirtualKeyStatus,
  VirtualKeyWithScopes,
} from "./gateway.rows.ts";
import type { PlaygroundRunInput, PlaygroundRunResult } from "./langwatch-models-playground.ts";
import type { VirtualKeyConfig } from "./virtual-key-config.ts";
import type {
  GatewayVirtualKeyProviderCredentialDto,
  VirtualKeyProviderCredentialInput,
} from "./virtual-key-provider-credential.ts";
import type {
  VirtualKeyApiApplicableBudgetsInput,
  VirtualKeyBudgetInput,
} from "./virtual-key.schemas.ts";

/** The REST credential a project door presented, as this module is told about it. */
export type GatewayRequestCredential = z.infer<typeof gatewayRequestCredentialSchema>;

/** A minted or read virtual key, published in the public REST surface's snake_case shape. */
export type GatewayVirtualKeySnakeDto = {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  status: "active" | "disabled" | "revoked";
  purpose: "user" | "langy";
  display_prefix: string;
  principal_user_id: string | null;
  trace_project_id: string | null;
  trace_project_archived: boolean;
  external_id: string | null;
  metadata: Record<string, string>;
  scopes: {
    scope_type: "organization" | "team" | "project";
    scope_id: string;
  }[];
  routing_policy_id: string | null;
  routing_mode: "none" | "fallback_all" | "policy";
  config: unknown;
  provider_credential: GatewayVirtualKeyProviderCredentialDto | null;
  revision: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  expires_at: string | null;
};

/** A window a usage or spend read is taken over. */
export type GatewayUsageWindow = Readonly<{ fromDate: Instant; toDate: Instant }>;

/** A draft or existing key, as the applicable-budget read takes it. */
export type GatewayApplicableBudgetTarget = Readonly<{
  organizationId: string;
  virtualKeyId: string | null;
  scopes: readonly GatewayVirtualKeyScope[];
  traceProjectId: string | null;
  principalUserId: string | null;
}>;

/**
 * Who a write acts as. Opaque on purpose: what a session IS belongs to the
 * process's authentication, not to this module, so a door hands one straight
 * to the checks below and never reads it.
 */
export type GatewayCaller = unknown;

/** Minting a key, as the application takes it. */
export type GatewayVirtualKeyCreateCommand = Readonly<{
  organizationId: string;
  name: string;
  description?: string | null;
  principalUserId?: string | null;
  scopes: GatewayVirtualKeyScope[];
  traceProjectId?: string | null;
  routingPolicyId?: string | null;
  routingMode?: "FALLBACK_ALL" | "NONE" | "POLICY";
  expiresAt?: Instant | null;
  budget?: VirtualKeyBudgetInput | null;
  config?: Partial<VirtualKeyConfig>;
  externalId?: string | null;
  metadata?: Record<string, string>;
  /** The key's own provider credential: it then routes only to it. */
  providerCredential?: VirtualKeyProviderCredentialInput;
  actorUserId: string;
  /** Anything other than USER marks the key product-managed. */
  purpose?: "USER" | "LANGY" | "CONNECT";
  /** Also park the secret under a one-time reveal id, for a reader other than this caller. */
  revealOnce?: boolean;
  /** The API key and person the create came in as; absent records the principal alone (ADR-210). */
  requestedBy?: GatewayCredentialRequester;
}>;

/** Editing a key: an absent field is left alone, null clears it. */
export type GatewayVirtualKeyUpdateCommand = Readonly<{
  id: string;
  organizationId: string;
  actorUserId: string;
  /** The revision this edit was made from; a key saved since is refused. Absent: not checked. */
  seenRevision?: string;
  name?: string;
  description?: string | null;
  scopes?: GatewayVirtualKeyScope[];
  traceProjectId?: string | null;
  routingPolicyId?: string | null;
  routingMode?: "FALLBACK_ALL" | "NONE" | "POLICY";
  expiresAt?: Instant | null;
  budget?: VirtualKeyBudgetInput | null;
  config?: Partial<VirtualKeyConfig>;
  externalId?: string | null;
  metadata?: Record<string, string>;
  /** Undefined leaves it alone; a value replaces it in place; null clears it. */
  providerCredential?: VirtualKeyProviderCredentialInput | null;
}>;

/** One key addressed by id inside its organization, by the person asking. */
export type GatewayVirtualKeyCommand = Readonly<{
  id: string;
  organizationId: string;
  actorUserId: string;
}>;

/** Every key of one organization, by the operator suspending its only member (ADR-209). */
export type GatewayOrganizationVirtualKeysRevokeCommand = Readonly<{
  organizationId: string;
  actorUserId: string;
}>;

/** One person's keys in these organizations, by the operator suspending them (ADR-209). */
export type GatewayUserVirtualKeysRevokeCommand = Readonly<{
  organizationIds: readonly string[];
  userId: string;
  actorUserId: string;
}>;

/** The same, with the reason a disable records. */
export type GatewayVirtualKeyDisableCommand = GatewayVirtualKeyCommand &
  Readonly<{ reason: string | null }>;

/** A key and the one moment its plaintext secret exists. */
export type GatewayMintedVirtualKey = Readonly<{
  virtualKey: GatewayVirtualKeyRecord;
  secret: string;
  /** Set only by a create that asked for `revealOnce`: the id that serves the secret once. */
  reveal?: Readonly<{ revealId: string; preview: string }>;
}>;

/** One group a per-member allowance can be pointed at. */
export type GatewayGroupTarget = Readonly<{ id: string; name: string; memberCount: number }>;

export type GatewayAgentCacheWriteInput = Readonly<{
  projectId: string;
  name: string;
  value: string;
  ttlSeconds?: number;
}>;

/** The key and host a stored ElevenLabs row reads conversations back with. Server-side only. */
export type GatewayElevenLabsApiCredential = Readonly<{ apiKey: string; baseUrl: string }>;

/** The account SID, auth token and origination number a stored Twilio row dials with. */
export type GatewayTwilioCredential = Readonly<{
  accountSid: string;
  authToken: string;
  fromNumber: string;
}>;

export type GatewayElevenLabsWebhookAnswer = Readonly<{
  status: 200 | 400 | 401 | 404;
  body: Readonly<{ received: true }> | Readonly<{ error: string }>;
}>;

/**
 * What the per-member budget overview names a budget's scope class as, from
 * the caller's own point of view. "other" is the honest answer for a scope
 * kind this module has no member-relative wording for.
 */
export type GatewayBudgetOverviewScopeClass =
  | "organization"
  | "team"
  | "project"
  | "personal"
  | "key"
  | "department"
  | "other";

/**
 * One budget in the per-member overview: the applicable-budget wire shape
 * plus the phrasing a surface renders after the numbers.
 */
export type GatewayBudgetOverviewItem = GatewayApplicableBudget & {
  scopeClass: GatewayBudgetOverviewScopeClass;
  scopePhrase: string;
  /** When the current window's spend resets to zero, ISO-8601 UTC. Null for
   * windows that never reset. */
  resetsAt: string | null;
  /** Top models by spend in the personal workspace this month; personal-class items only,
   * and only when asked for. */
  topModels?: { model: string; spentUsd: number }[];
};

/**
 * Every budget binding one member's own keys in one organization: the
 * personal page, the CLI epilogue and any REST mirror all read this.
 */
export type GatewayBudgetOverviewForUser = {
  /** False when this org gives the member no gateway path at all: the
   * governance flag is off, or they are not a member. */
  gatewayAccess: boolean;
  reason?: "flag_off" | "no_membership";
  budgets: GatewayBudgetOverviewItem[];
};

/** Callable gateway capability shared by API, worker, and task processes. */
export type GatewayInternalCodexRefreshResult =
  | { status: "refreshed"; accessToken: string; accountId: string }
  | { status: "not_connected" }
  | { status: "session_expired" }
  | { status: "unavailable" };

export type GatewayInternalSpendSubmission =
  | { status: "unavailable" }
  | { status: "unregistered"; command: "admitSpend" | "confirmSpend" | "failSpend" }
  | { status: "accepted"; accepted: number; rejected: { index: number; code: string }[] };

/** The LangWatch-hosted provider a connected install's gateway reaches for one organization. */
export type GatewayConnectUpstream = Readonly<{
  organizationId: string;
  /** The Connect gateway endpoint; the slot calls its `/v1`. */
  baseUrl: string;
  /** The install's `lwl_` token, presented as the slot's key. */
  token: string;
  instanceId: string;
}>;

/** Why a presented license token resolves to no key; each is its own wire code. */
export type GatewayLicenseTokenRefusal =
  | "connect_license_token_malformed"
  | "connect_instance_required"
  | "connect_license_not_registered"
  | "connect_license_revoked"
  | "connect_license_expired"
  | "connect_wrong_instance"
  | "connect_credential_pending";

/** The managed key a license token runs under, and what its token may carry. */
export type GatewayLicenseTokenResolution =
  | {
      ok: true;
      key: GatewayVirtualKeyRecord;
      /** The license end or the key's own expiry, whichever comes first; absent for neither. */
      notAfter?: Instant;
      connectServices: string[];
    }
  | { ok: false; code: GatewayLicenseTokenRefusal };

/** The claims a virtual-key JWT carries. */
export type GatewayJwtClaimsInput = {
  vk_id: string;
  project_id: string | null;
  team_id: string | null;
  org_id: string;
  principal_id: string | null;
  revision: string;
  notAfter?: Instant | null;
  /** Ends the token alone, with no claim: the gateway re-resolves rather than ending the key. */
  tokenNotAfter?: Instant | null;
  /** The hosted services of the license a CONNECT key runs under; absent otherwise. */
  connect_services?: string[];
  /** A LangWatch API key's managed model key: it may call only the LangWatch models (ruling 2). */
  langwatch_models_only?: boolean;
};

export type GatewaySignedJwt = { jwt: string; expiresAt: number };

export type GatewayCodexRefreshInput = { providerRowId: string };

/** The changes after `since`, and the revision they reach. */
export type GatewayChangeFeed = {
  currentRevision: bigint;
  events: {
    kind: string;
    virtualKeyId: string | null;
    budgetId: string | null;
    modelProviderId: string | null;
    projectId: string | null;
    revision: bigint;
  }[];
};

export type GatewayGuardrailCheckInput = {
  projectId: string;
  guardrailIds: string[];
  direction: "request" | "response" | "stream_chunk";
  content?: {
    messages?: unknown;
    output?: unknown;
    chunk?: unknown;
    tools?: unknown;
    mcps?: unknown;
  };
  /** The caller abandoning the check aborts the evaluators still running. */
  signal?: AbortSignal | undefined;
};

export type GatewayGuardrailCheckResult =
  | { status: "unavailable" }
  /** A fail-closed guardrail had no verdict by the deadline: retryable, never an allow. */
  | { status: "deadline_exceeded" }
  | {
      status: "evaluated";
      verdict: {
        decision: "allow" | "block" | "modify";
        reason: string | null;
        modified_content: Record<string, unknown> | null;
        policies_triggered: string[];
        failed_open: { id: string; reason: string }[];
      };
    };

export type GatewayBucketSpendInput = { budgetId: string; endUserId: string };

export type GatewayBucketSpendResult =
  | { status: "not_found" }
  | { status: "available"; spentMicroUsd: number; bucketScopeId: string | null };

export type GatewayRealtimeReservation = {
  sessionId: string;
  projectId: string;
  organizationId: string;
  virtualKeyId: string;
  modelProviderId: string;
  vendor: string;
  agentId?: string;
  model: string;
  traceId?: string;
  requestedModel?: string;
  kind?: string;
  metering?: GatewayRealtimeMetering;
  transcriptionModel?: string;
  endUserId?: string;
  credentialExpiresAt?: Instant;
};

/** Who measures a session's usage: the caller reporting it, or the gateway observing it. */
export type GatewayRealtimeMetering = "client" | "gateway";

export type GatewayRealtimeReservationResult =
  /** `unreported` counts the sessions the key's blocking budgets cannot see, from the 20th on. */
  | { ok: true; unreported?: { count: number } }
  | { ok: false; reason: "session_limit"; open: number; limit: number }
  | { ok: false; reason: "unavailable" };

/** What the mint learned after booking: either field alone, or both. */
export type GatewayRealtimeCorrelation = {
  sessionId: string;
  projectId: string;
  vendorConversationId?: string;
  credentialExpiresAt?: Instant;
};

export type GatewayRealtimeRelease = {
  sessionId: string;
  projectId: string;
  status: "FAILED" | "EXPIRED";
  reason: string;
};

/** Whether a session update landed, found nothing, or had no session store to land in. */
export type GatewayRealtimeSessionUpdate = "applied" | "not_found" | "unavailable";

export type GatewayRealtimeUsageReport = {
  sessionId: string;
  projectId: string;
  virtualKeyId: string;
  /** Absent only on a bare close. */
  usage?: SpendUsage;
  /** Names one report. Absent means `usage` is the session total and closes it. */
  reportKey?: string;
  /** Prices this report under another catalog id than the session's. */
  model?: string;
  /** Prices this report under the session's transcription model, unless `model` names one. */
  pricedAs?: "transcription";
  /** Closes the session after recording. */
  final?: boolean;
  durationMs?: number;
  source?: GatewayRealtimeMetering;
};

/** Whether a blocking budget on the key's chain is at or past its limit. */
export type GatewayRealtimeBudgetVerdict = {
  exceeded: boolean;
  scope?: string;
  budgetId?: string;
  /** The budgets could not be read in time, so `exceeded` is not a finding. */
  unknown?: true;
};

/** What one usage report did, and where the session's money stands after it. */
export type GatewayRealtimeUsageReceipt = {
  status: "recorded" | "duplicate" | "closed" | "already_closed";
  costNanoUsd: number;
  sessionCostNanoUsd: number;
  budget: GatewayRealtimeBudgetVerdict;
};

export type GatewayRealtimeUsageOutcome = GatewayRealtimeUsageReceipt | "not_found" | "unavailable";

/** Spend of one request type across tenants, in an optional epoch-millisecond window. */
export type GatewaySpendByRequestTypeQuery = {
  tenantIds: readonly string[];
  requestType: string;
  fromMs?: number;
  toMs?: number;
};

/**
 * One organization's PII redaction model batches on one UTC day, from the confirmed
 * `pii_redaction` rows of the spend ledger (ADR-201): one row per batch the model answered or
 * held, priced or free. Failed calls are never recorded there.
 */
export type GatewayPiiRedactionSpendDay = {
  /** Start of the UTC day, epoch milliseconds. */
  day: number;
  organizationId: string;
  batches: number;
  texts: number;
  characters: number;
  /** Characters of batches recorded at price zero: the free list, a free plan or self-hosted. */
  freeCharacters: number;
  /** The customer price, integer nano-USD. */
  priceNanoUsd: number;
  /** Our own estimated model cost (Lambda duration at 7 GB plus the request fee), nano-USD. */
  costNanoUsd: number;
};

/** One page of these tenants' confirmed rows of one request type, oldest change first. */
export type GatewayConfirmedSpendQuery = {
  tenantIds: readonly string[];
  requestType: string;
  cursor?: string | null;
  limit: number;
};

/** One confirmed ledger row, as much of it as a copy of its spend needs. */
export type GatewayConfirmedSpendRow = {
  /** The project the row was written under. */
  tenantId: string;
  requestId: string;
  /** Integer nano USD, the row's customer price. */
  costNanoUsd: number;
  /** Epoch milliseconds. */
  occurredAt: number;
};

export type GatewayConfirmedSpendPage = {
  rows: GatewayConfirmedSpendRow[];
  nextCursor: string | null;
};

/** One page of a project's spend-event ledger, newest first. */
export type GatewaySpendEventsPageQuery = {
  projectId: string;
  fromMs: number;
  toMs: number;
  filters?: SpendFilters;
  cursor?: { occurredAtMs: number; gatewayRequestId: string };
  limit?: number;
};

/** One page of spend events across project tenants in the given statuses, newest first. */
export type GatewaySpendEventsAcrossTenantsQuery = {
  tenantIds: readonly string[];
  statuses: readonly SpendEventStatus[];
  fromMs?: number;
  toMs?: number;
  cursor?: string | null;
  limit: number;
};

/** A page of spend rows and the opaque cursor of the next, null on the last. */
export type GatewaySpendEventsAcrossTenantsPage = {
  rows: SpendEventRow[];
  nextCursor: string | null;
};

/** One request's spend row in any of these tenants, in one of these statuses. */
export type GatewaySpendEventAcrossTenantsQuery = {
  tenantIds: readonly string[];
  gatewayRequestId: string;
  statuses: readonly SpendEventStatus[];
};

/**
 * A key found by a presented secret: `presentedPreviousSecret` when it is the one a
 * rotation replaced.
 */
export type GatewayPresentedVirtualKey = GatewayVirtualKeyRecord & {
  presentedPreviousSecret: boolean;
};

/** How a /changes long-poll's wait ended: the organization's feed moved, or time ran out. */
export type GatewayChangeWait = { outcome: "moved"; head: bigint } | { outcome: "timed_out" };

export interface GatewayInternalProtocol {
  findVirtualKeyBySecret(secret: string): Promise<GatewayPresentedVirtualKey | null>;
  /** Whether the person a key descends from is in standing in its organisation (ADR-210). */
  getPersonStanding(input: { organizationId: string; userId: string }): Promise<boolean>;
  /** Resolves an `lwl_` token by the facts licensing wrote onto its managed key. */
  resolveLicenseToken(input: {
    token: string;
    instanceId: string | undefined;
  }): Promise<GatewayLicenseTokenResolution>;
  findTraceDestination(projectId: string): Promise<{ id: string; teamId: string } | null>;
  signJwt(input: GatewayJwtClaimsInput): GatewaySignedJwt;
  touchVirtualKeyUsage(id: string): Promise<void>;
  refreshCodex(input: GatewayCodexRefreshInput): Promise<GatewayInternalCodexRefreshResult>;
  findVirtualKeyForConfig(id: string): Promise<VirtualKeyWithScopes | null>;
  configVersionToken(input: VirtualKeyWithScopes): Promise<string>;
  materialiseConfig(input: VirtualKeyWithScopes): Promise<unknown>;
  listChanges(organizationId: string, since: bigint, limit: number): Promise<GatewayChangeFeed>;
  currentRevision(organizationId: string): Promise<bigint>;
  /** Waits until the organization's feed passes `after`, or until the deadline. */
  awaitChange(input: {
    organizationId: string;
    after: bigint;
    deadline: Instant;
  }): Promise<GatewayChangeWait>;
  checkGuardrails(input: GatewayGuardrailCheckInput): Promise<GatewayGuardrailCheckResult>;
  budgetBucketSpend(input: GatewayBucketSpendInput): Promise<GatewayBucketSpendResult>;
  submitSpendCommands(
    records: GatewayInternalSpendCommandRecord[],
  ): Promise<GatewayInternalSpendSubmission>;
  reserveRealtimeSession(
    input: GatewayRealtimeReservation,
  ): Promise<GatewayRealtimeReservationResult>;
  correlateRealtimeSession(
    input: GatewayRealtimeCorrelation,
  ): Promise<GatewayRealtimeSessionUpdate>;
  releaseRealtimeSession(input: GatewayRealtimeRelease): Promise<GatewayRealtimeSessionUpdate>;
  reportRealtimeSessionUsage(
    input: GatewayRealtimeUsageReport,
  ): Promise<GatewayRealtimeUsageOutcome>;
}

/**
 * What the install-wide usage report counts here (ADR-156, section 10): the
 * requests through the gateway and what they cost, since `since` where one is
 * given, and when the first request was. Epoch milliseconds.
 */
export interface GatewayUsageCount {
  readonly requests: number;
  readonly spendUsd: number;
  readonly firstRequestAt?: number;
}

/**
 * One project's gateway requests on one UTC day, per virtual key and provider row, for staff
 * investigation reads (ADR-202): ids, counts and USD only. `day` is the day's start, epoch ms.
 */
export interface GatewayDailyKeySpend {
  readonly projectId: string;
  readonly day: number;
  readonly virtualKeyId: string;
  /** The model provider row the gateway dispatched to; empty when unresolved. */
  readonly providerId: string;
  readonly requests: number;
  readonly failedRequests: number;
  readonly spendUsd: number;
}

/** One provider in a key's dispatch chain: the row's id and provider type, never its keys. */
export interface GatewayDispatchChainEntry {
  readonly modelProviderId: string;
  readonly provider: string;
}

/** A key a project reaches, by id and creation time (epoch milliseconds), for staff paging. */
export interface GatewayProjectKeyRef {
  id: string;
  createdAt: number;
}

/**
 * One key's owner and lifecycle, for staff investigation reads (ADR-202): ids, states, times
 * (epoch milliseconds) and scopes. Never its secret, hash, display prefix or config.
 */
export interface GatewayVirtualKeyOpsFacts {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly status: VirtualKeyStatus;
  readonly purpose: VirtualKeyPurpose;
  readonly createdAt: number;
  readonly revokedAt: number | null;
  readonly disabledAt: number | null;
  readonly principalUserId: string | null;
  readonly traceProjectId: string | null;
  readonly scopes: readonly GatewayVirtualKeyScope[];
}

/**
 * Which providers one virtual key dispatches to, in order, and why the others it reaches were
 * dropped, for staff investigation reads (ADR-202): ids, types and settings only, no secrets.
 */
export interface GatewayKeyDispatchChain {
  readonly virtualKeyId: string;
  readonly traceProjectId: string | null;
  readonly status: VirtualKeyStatus;
  readonly purpose: VirtualKeyPurpose;
  readonly routingMode: VirtualKeyRoutingMode;
  readonly routingPolicyId: string | null;
  readonly routingPolicyName: string | null;
  /** The key's provider allowlist; null allows every provider it reaches. */
  readonly providersAllowed: readonly string[] | null;
  /** The order the gateway tries providers in, as its config bundle ships it. */
  readonly chain: readonly GatewayDispatchChainEntry[];
  /** Reached and allowed, but the routing policy leaves them out. */
  readonly routingExcluded: readonly GatewayDispatchChainEntry[];
  /** Reached, but the allowlist leaves them out. */
  readonly accessExcluded: readonly GatewayDispatchChainEntry[];
}

/** Which of the asked provider rows an organization's live keys dispatch to (ADR-202). */
export interface GatewayLiveKeyProviderUse {
  readonly usedModelProviderIds: readonly string[];
  /** False when the organization has more live keys than one read checks: a row may be missed. */
  readonly everyKeyChecked: boolean;
}

/** One UTC day of the metered lane: charged requests at their latest status, nano-USD. */
export interface GatewaySpendDay {
  readonly day: string;
  readonly amountNanoUsd: number;
  readonly requestCount: number;
  readonly pricedRequestCount: number;
  readonly requestsWithoutAmount: number;
}

/** What one guardrail runs: its evaluator at its label, or what the evaluator's monitor says. */
export type GatewayAttachedGuardrail = Readonly<{
  projectId: string;
  evaluatorId: string;
  evaluatorLabel: string | null;
  usesMonitor: boolean;
}>;

/** A guardrail an evaluator's save would leave without a verdict, as its refusal names it. */
export type GatewayStoppedGuardrail = Readonly<Pick<GatewayGuardrailResource, "id" | "name">>;

export interface GatewayApi extends GatewayInternalProtocol {
  /**
   * The door that verifies the Go data plane's signed calls. A peer family the
   * data plane also calls (the hosted Connect routes) binds it, not a copy.
   */
  internalDoor(): RestIdentity;
  getAgentCacheEntry(input: {
    projectId: string;
    name: string;
  }): Promise<{ name: string; value: string }>;
  putAgentCacheEntry(
    input: GatewayAgentCacheWriteInput,
  ): Promise<{ name: string; ttl_seconds: number }>;
  claimAgentCacheEntry(
    input: GatewayAgentCacheWriteInput,
  ): Promise<{ name: string; claimed: boolean; ttl_seconds: number }>;
  deleteAgentCacheEntry(input: { projectId: string; name: string }): Promise<void>;
  receiveElevenLabsWebhook(input: {
    modelProviderId: string;
    rawBody: string;
    signature: string | undefined;
  }): Promise<GatewayElevenLabsWebhookAnswer>;
  /** Throws `voice_key_missing` when the row is not ElevenLabs or holds no key. */
  getElevenLabsApiCredential(input: {
    modelProviderId: string;
  }): Promise<GatewayElevenLabsApiCredential>;
  /** Main's `getTwilioCredential`; throws `voice_key_missing` for a non-Twilio or keyless row. */
  getTwilioCredential(input: { modelProviderId: string }): Promise<GatewayTwilioCredential>;

  /** Refuses an organization id that names no organization. */
  assertOrganizationExists(organizationId: string): Promise<void>;
  /** The organization a project belongs to, or null when the project is unknown. */
  findProjectOrganization(projectId: string): Promise<string | null>;
  /** The organization behind the project a REST credential authenticated as. */
  organizationIdForProject(projectId: string): Promise<string>;
  /** Identity a REST credential authorizes as, plus a stable audit-row actor id. */
  actorForCredential(input: { projectId: string; credential: GatewayRequestCredential }): {
    actor: GatewayCaller;
    actorUserId: string;
  };
  /**
   * Any API key the key door admitted, as the organization it acts in and who a write is
   * recorded as. The door asked the route's permission; this asks none.
   */
  getKeyCaller(input: { caller: GatewayKeyCaller }): Promise<GatewayAuthorizedKeyCaller>;
  /** Tenant-wide write by project credential, checked at the organization. */
  authorizeOrganizationWideOperation(input: {
    actor: GatewayCaller;
    organizationId: string;
    permission: string;
  }): Promise<void>;

  listBudgetsWithHealth(organizationId: string): Promise<GatewayBudgetListWithHealth>;
  listProjectBudgetsWithHealth(projectId: string): Promise<GatewayBudgetListWithHealth>;
  listBudgetScopeTargets(
    budgets: { scopeType: string; scopeId: string }[],
    organizationId: string | null,
  ): Promise<Map<string, GatewayBudgetScopeTarget>>;
  findBudgetDetail(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayBudgetDetail | null>;
  /** The budget's detail; throws the handled 404 when this organization holds none by that id. */
  getBudgetDetail(input: { id: string; organizationId: string }): Promise<GatewayBudgetDetail>;
  /** The voice sessions in the budget's scope with no usage report; null when there are none. */
  findBudgetUnreportedSessions(input: {
    budget: GatewayBudgetResource;
  }): Promise<GatewayBudgetUnreportedSessions | null>;
  createBudget(input: CreateGatewayBudgetInput): Promise<GatewayBudgetResource>;
  updateBudget(input: UpdateGatewayBudgetInput): Promise<GatewayBudgetResource>;
  archiveBudget(input: ArchiveGatewayBudgetInput): Promise<GatewayBudgetResource>;
  resetBudget(input: ResetGatewayBudgetInput): Promise<GatewayBudgetResource>;
  /** A cursor page of an organization's budgets, with live health, for the credentialed listing. */
  listBudgetPageWithHealth(input: {
    organizationId: string;
    limit: number;
    cursor: { createdAt: Instant; id: string } | null;
    scopeTypes?: readonly string[] | undefined;
    externalId?: string | undefined;
  }): Promise<GatewayBudgetPageWithHealth>;
  /** One budget with live health; throws `budget_not_found` outside this organization. */
  getBudgetWithHealth(input: { id: string; organizationId: string }): Promise<GatewayBudgetHealth>;
  /** Whether any active key could produce traffic against this budget's own scope target. */
  budgetScopeReach(input: {
    organizationId: string;
    scope: { scopeType: string; scopeId: string };
  }): Promise<GatewayBudgetScopeReachResult>;
  /** Provider row id to its display label, for a whole page in one read. */
  resolveProviderLabels(
    budgets: readonly { providerKey: string | null }[],
  ): Promise<Map<string, string>>;
  listGroupTargets(organizationId: string): Promise<readonly GatewayGroupTarget[]>;
  /** Member count per-GROUP allowance covers, batched over a page. */
  groupMemberCounts(
    budgets: readonly { scopeType: string; scopeId: string }[],
  ): Promise<Map<string, number>>;
  /** The budgets one debit lands on, as the spend graph resolves them. */
  resolveApplicableBudgets(input: GatewayBudgetResolutionTarget): Promise<GatewayResolvedBudget[]>;
  /** Main's `GatewayBudgetService.check` (budget.service.ts:1241), read by the CLI. */
  checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult>;
  /**
   * Whether an online evaluation may call its judge: its daily cap and the project's, team's and
   * organization's blocking budgets, against a ledger reading a few seconds old (ADR-275).
   */
  checkOnlineEvaluationBudget(
    input: OnlineEvaluationBudgetCheckInput,
  ): Promise<OnlineEvaluationBudgetCheck>;
  /** Main's ClickHouse budget `insertDebit` (budget.clickhouse.repository.ts:615). */
  insertSpendDebit(rows: readonly GatewayBudgetDebitRow[]): Promise<void>;
  /** Main's ingest `BUDGET_UPDATED` append (ingestionRoutes.ts:825). */
  appendBudgetChange(input: GatewayBudgetChangeInput): Promise<void>;

  listCacheRules(organizationId: string): Promise<GatewayCacheRuleResource[]>;
  /** Cursor page of org cache rules, priority-ordered. */
  listCacheRulePage(input: {
    organizationId: string;
    limit: number;
    cursor: GatewayCacheRuleCursor | null;
  }): Promise<GatewayCacheRuleResource[]>;
  findCacheRule(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayCacheRuleResource | null>;
  /** The organization's cache rule; throws the handled 404 when it holds none by that id. */
  getCacheRule(input: { id: string; organizationId: string }): Promise<GatewayCacheRuleResource>;
  createCacheRule(input: CreateGatewayCacheRuleInput): Promise<GatewayCacheRuleResource>;
  updateCacheRule(input: UpdateGatewayCacheRuleInput): Promise<GatewayCacheRuleResource>;
  archiveCacheRule(input: ArchiveGatewayCacheRuleInput): Promise<GatewayCacheRuleResource>;

  /** Org-wide and project-scoped A2A targets; each A2A operation refuses a missing organization. */
  listA2aTargets(organizationId: string): Promise<GatewayA2aTargetDto[]>;
  createA2aTarget(input: CreateGatewayA2aTargetInput): Promise<GatewayA2aTargetDto>;
  updateA2aTarget(input: UpdateGatewayA2aTargetInput): Promise<GatewayA2aTargetDto>;
  /** The kill switch for one target: the gateway refuses calls to a blocked target. */
  setA2aTargetBlocked(input: SetGatewayA2aTargetBlockedInput): Promise<GatewayA2aTargetDto>;
  archiveA2aTarget(input: {
    id: string;
    organizationId: string;
    actorUserId: string;
  }): Promise<GatewayA2aTargetDto>;
  /** The project's own targets; org-wide ones stay with the organization. */
  listProjectA2aTargets(input: { projectId: string }): Promise<GatewayA2aTargetDto[]>;
  updateProjectA2aTarget(input: UpdateProjectGatewayA2aTargetInput): Promise<GatewayA2aTargetDto>;
  setProjectA2aTargetBlocked(
    input: SetProjectGatewayA2aTargetBlockedInput,
  ): Promise<GatewayA2aTargetDto>;
  archiveProjectA2aTarget(input: {
    id: string;
    projectId: string;
    actorUserId: string;
  }): Promise<GatewayA2aTargetDto>;

  listGuardrails(projectId: string): Promise<ListedGatewayGuardrail[]>;
  findGuardrail(input: { id: string; projectId: string }): Promise<GatewayGuardrailResource | null>;
  /** Every evaluator of the project as a guardrail may run it, the refused ones included. */
  listGuardrailEvaluators(projectId: string): Promise<GatewayGuardrailEvaluator[]>;
  /** One evaluator at a label, or its latest version. */
  getGuardrailEvaluator(input: {
    projectId: string;
    evaluatorId: string;
    label: string | null;
  }): Promise<GatewayGuardrailEvaluator>;
  createGuardrail(input: CreateGatewayGuardrailInput): Promise<GatewayGuardrailResource>;
  updateGuardrail(input: UpdateGatewayGuardrailInput): Promise<GatewayGuardrailResource>;
  archiveGuardrail(input: ArchiveGatewayGuardrailInput): Promise<void>;
  /** Guardrails on these evaluators that a working key attaches, in any project (staff reads). */
  findAttachedGuardrails(input: {
    evaluatorIds: readonly string[];
  }): Promise<GatewayAttachedGuardrail[]>;
  /**
   * The guardrails on this evaluator that check calls today and could not once it is as given:
   * those on its latest version, or those on the named label. Evaluator asks before it writes.
   * `nothingRuns` says no run of it can answer any more, so each one that checks calls stops.
   */
  findGuardrailsStoppedBy(input: {
    evaluator: Evaluator;
    label?: string;
    nothingRuns?: boolean;
  }): Promise<GatewayStoppedGuardrail[]>;

  // ── Virtual keys: visibility, projection, and the writes ─────────────────

  /**
   * Organization keys narrowed to what this person can see. Visibility is
   * membership-based, not permission-based, so a non-member gets an empty
   * list rather than a refusal.
   */
  listVisibleVirtualKeys(input: {
    organizationId: string;
    userId: string;
  }): Promise<GatewayVirtualKeyRecord[]>;
  /** Whether one already-loaded key is visible to this person. */
  isVirtualKeyVisible(input: {
    organizationId: string;
    userId: string;
    virtualKey: GatewayVirtualKeyRecord;
  }): Promise<boolean>;
  /**
   * One key for a by-id read under that same rule: a key outside the caller's
   * membership set is answered as not found, so nothing leaks its existence.
   */
  getVisibleVirtualKeyForUser(input: {
    organizationId: string;
    id: string;
    userId: string;
  }): Promise<GatewayVirtualKeyRecord>;
  /**
   * Live keys held by a person (any person when unnamed), newest first: main's
   * personal-key reads.
   */
  findPersonalVirtualKeys(input: {
    organizationId?: string;
    principalUserId?: string;
  }): Promise<GatewayVirtualKeyRecord[]>;
  findVirtualKeyById(id: string, organizationId: string): Promise<GatewayVirtualKeyRecord | null>;
  /** One key anchored to this organization, without any visibility rule. */
  getExistingVirtualKey(input: {
    organizationId: string;
    id: string;
  }): Promise<GatewayVirtualKeyRecord>;
  /**
   * Who a virtual key route was called by, with the one project the credential acts in or none.
   * The door asked the route's permission; each key's own scopes are asked where it is read.
   */
  getVirtualKeyCaller(input: {
    caller: GatewayVirtualKeyCaller;
  }): Promise<GatewayAuthorizedVirtualKeyCaller>;
  /**
   * A page narrowed to what the caller reads: for one project, org-scoped keys, its team's and
   * its own; for a key naming no project, the keys it holds `virtualKeys:view` on. Applied to
   * the page, not the query, so a page can be shorter than `limit` without the walk done.
   */
  visibleToVirtualKeyCaller(input: {
    caller: GatewayAuthorizedVirtualKeyCaller;
    virtualKeys: readonly GatewayVirtualKeyRecord[];
  }): Promise<GatewayVirtualKeyRecord[]>;
  /** One key under that same rule, or the not-found refusal. */
  getVirtualKeyForCaller(input: {
    caller: GatewayAuthorizedVirtualKeyCaller;
    id: string;
    permission: string;
  }): Promise<GatewayVirtualKeyRecord>;
  /** A page of an organization's keys, newest first, for the credentialed listing. */
  getVirtualKeyPage(input: {
    organizationId: string;
    limit: number;
    cursor: { createdAt: Instant; id: string } | null;
    externalId?: string | undefined;
  }): Promise<GatewayVirtualKeyRecord[]>;
  /** The camelCase projection, for a page of keys in ONE destination read. */
  toVirtualKeyCamelDtos(input: {
    virtualKeys: readonly GatewayVirtualKeyRecord[];
  }): Promise<VirtualKeyCamelDtoResponse[]>;
  toVirtualKeyCamelDto(virtualKey: GatewayVirtualKeyRecord): Promise<VirtualKeyCamelDtoResponse>;
  /** The published snake_case projection, batched the same way. */
  toVirtualKeySnakeDtos(input: {
    virtualKeys: readonly GatewayVirtualKeyRecord[];
  }): Promise<GatewayVirtualKeySnakeDto[]>;
  toVirtualKeySnakeDto(virtualKey: GatewayVirtualKeyRecord): Promise<GatewayVirtualKeySnakeDto>;
  /** Parses a REST budget-write field against the same schema the tRPC door validates with. */
  parseVirtualKeyBudget(
    input: unknown,
  ):
    | { success: true; data: VirtualKeyBudgetInput }
    | { success: false; error: { message: string } };

  createVirtualKey(input: GatewayVirtualKeyCreateCommand): Promise<GatewayMintedVirtualKey>;
  updateVirtualKey(input: GatewayVirtualKeyUpdateCommand): Promise<GatewayVirtualKeyRecord>;
  rotateVirtualKey(input: GatewayVirtualKeyCommand): Promise<GatewayMintedVirtualKey>;
  revokeVirtualKey(input: GatewayVirtualKeyCommand): Promise<GatewayVirtualKeyRecord>;
  /**
   * Ends a product-managed key for the feature that minted it, which `revokeVirtualKey` refuses.
   * A key that is not product-managed or already gone is left alone, so it is safe to repeat.
   */
  revokeManagedVirtualKey(input: GatewayVirtualKeyCommand): Promise<void>;
  /**
   * Suspension (ADR-209): every unrevoked key of the organization, product-managed ones too,
   * each through `revokeVirtualKey`'s path. Answers how many this call revoked; a rerun, 0.
   */
  revokeOrganizationVirtualKeys(
    input: GatewayOrganizationVirtualKeysRevokeCommand,
  ): Promise<{ revoked: number }>;
  /**
   * Revokes the live virtual keys in these organizations created by or attributed to this
   * person (ADR-209), each through `revokeVirtualKey`'s path. A rerun answers 0.
   */
  revokeVirtualKeysOfUser(input: GatewayUserVirtualKeysRevokeCommand): Promise<{ revoked: number }>;

  disableVirtualKey(input: GatewayVirtualKeyDisableCommand): Promise<GatewayVirtualKeyRecord>;
  enableVirtualKey(input: GatewayVirtualKeyCommand): Promise<GatewayVirtualKeyRecord>;

  /** Manage on every draft scope and on the trace destination, before any read. */
  authorizeVirtualKeyScopeSelection(input: {
    actor: GatewayCaller;
    organizationId: string;
    scopes: readonly GatewayVirtualKeyScope[];
    traceProjectId?: string | null;
  }): Promise<void>;
  /**
   * The whole create pre-flight, including the guardrail references. A project
   * credential names its project: a key for exactly that project needs create, not manage.
   */
  authorizeVirtualKeyCreate(input: {
    actor: GatewayCaller;
    /** A session's impersonator: no key is minted while one acts as a member. */
    impersonatorId?: string | undefined;
    organizationId: string;
    scopes: readonly GatewayVirtualKeyScope[];
    traceProjectId?: string | null;
    guardrailAttachments?: unknown;
    callerProjectId?: string;
    /** The key carries its own provider credential, which needs provider manage. */
    setsProviderCredential?: boolean;
  }): Promise<void>;
  /**
   * The update pre-flight: standing on the key, plus manage on any new scope.
   * Answers the stored key it judged, so a caller that needs it does not read
   * the row a second time.
   */
  authorizeVirtualKeyUpdate(input: {
    actor: GatewayCaller;
    organizationId: string;
    id: string;
    scopes?: readonly GatewayVirtualKeyScope[];
    traceProjectId?: string | null;
    guardrailAttachments?: unknown;
    /** These too say where the key's calls go, which in a personal project may be its owner's to
     *  decide (ADR-272). */
    routingPolicyId?: string | null;
    routingMode?: VirtualKeyRoutingMode;
    config?: Partial<VirtualKeyConfig>;
    /** The update sets, replaces or clears the key's own provider credential. */
    setsProviderCredential?: boolean;
  }): Promise<GatewayVirtualKeyRecord>;
  /** One permission on one of the key's existing scopes, over the same read. */
  authorizeVirtualKeyOperation(input: {
    actor: GatewayCaller;
    /** A session's impersonator: a rotation is refused while one acts as a member. */
    impersonatorId?: string | undefined;
    organizationId: string;
    id: string;
    permission: string;
  }): Promise<GatewayVirtualKeyRecord>;

  // ── Usage and spend ──────────────────────────────────────────────────────

  /** Whether this deployment has the spend source a key's cost is read from. */
  isSpendSourceAvailable(): boolean;
  /** Where the gateway runs for this deployment, as configured; undefined where nothing says. */
  getDeploymentAddresses(): GatewayDeploymentAddresses;
  usageSummary(input: {
    organizationId: string;
    virtualKeyIds: string[];
    window: GatewayUsageWindow;
  }): Promise<GatewayUsageSummary>;
  usageSummaryForVirtualKey(input: {
    organizationId: string;
    virtualKeyId: string;
    window: GatewayUsageWindow;
    model?: string;
  }): Promise<GatewayVirtualKeyUsageSummary>;
  /**
   * What the organization's projects spent on LangWatch's own models, in whole UTC days. An
   * organization admin reads every project; anyone else only the projects they may see usage of.
   */
  langwatchModelsUsage(input: {
    organizationId: string;
    userId: string;
    fromDay: string;
    toDay: string;
  }): Promise<GatewayLangWatchModelsUsage>;
  /** One Models Playground run through the models door, paid-only (ADR-276). */
  runLangwatchModelsPlayground(input: PlaygroundRunInput): Promise<PlaygroundRunResult>;
  /** The LangWatch models offered on the gateway with their prices; none while they are off. */
  listLangwatchModels(input: { organizationId: string }): Promise<LangwatchModelList>;
  /** Every budget binding this member's own keys in this organization, with
   * spend and scope phrasing. */
  budgetOverviewForUser(input: {
    organizationId: string;
    userId: string;
    /** Adds up to three top models to each personal budget. */
    includeTopModels?: boolean;
  }): Promise<GatewayBudgetOverviewForUser>;
  /**
   * The /me budget banner: the gateway's own check at a projected cost of zero on the
   * caller's personal key, so the banner and the command line's pre-check agree.
   */
  getPersonalBudget(input: {
    userId: string;
    organizationId: string;
  }): Promise<GatewayPersonalBudget>;
  spendByVirtualKey(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
    window: GatewayUsageWindow;
  }): Promise<Map<string, { spentUsd: string; requests: number }>>;
  /** One key's spend over the window, zero when it spent none; refused without a spend source. */
  getVirtualKeySpend(input: {
    organizationId: string;
    virtualKeyId: string;
    window: GatewayUsageWindow;
  }): Promise<{ spentUsd: string; requests: number }>;
  /** The budget each named key carries of its own, with this period's spend. */
  loadDirectBudgetsForKeys(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
    now: Instant;
  }): Promise<Map<string, GatewayVirtualKeyDirectBudget>>;
  /** Every budget that would constrain a draft or an existing key. */
  listApplicableBudgets(input: {
    target: GatewayApplicableBudgetTarget;
  }): Promise<GatewayApplicableBudget[]>;
  /** Whether a person belongs to this organization. */
  isOrganizationMember(input: { organizationId: string; userId: string }): Promise<boolean>;
  /**
   * The budgets an existing key (as stored, if the caller sees it) or a draft (if the caller may
   * manage every scope in it) would run under; a draft's principal must be an organization member.
   */
  listApplicableBudgetsForSelection(input: {
    selection: VirtualKeyApiApplicableBudgetsInput;
    userId: string;
    caller: GatewayCaller;
  }): Promise<GatewayApplicableBudget[]>;
  /**
   * This month's spend and direct budget for every key the person sees; refused where the
   * deployment has no spend source, rather than a $0.00 indistinguishable from no spend.
   */
  listVirtualKeySpendThisMonth(input: {
    organizationId: string;
    userId: string;
  }): Promise<VirtualKeySpendThisMonth>;

  /**
   * Appends one confirmed outcome the caller priced itself. The spine takes
   * the price as given: a judgement's model is not in the registry, so the
   * drain path's re-rating would answer zero for it.
   */
  recordPricedSpend(input: GatewayPricedSpend): Promise<GatewayPricedSpendResult>;

  /**
   * Appends one call LangWatch made with stored provider credentials, rated against the model
   * registry and debited from the project's, team's and organization's budgets (ADR-193).
   */
  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult>;

  /**
   * What one request type has cost these tenants, in integer nano-USD, over the
   * whole ledger or the window given. Confirmed rows only, and 0 where this
   * deployment has no spend source: an absent ledger was never written to.
   */
  sumSpendNanoUsdByRequestType(input: GatewaySpendByRequestTypeQuery): Promise<number>;

  /**
   * Staff investigation read (ADR-202): every organization's PII redaction model batches per UTC
   * day in `[fromMs, toMs)`, across every ClickHouse server; a server that cannot be read is
   * named in `unreadServers` rather than failing the read.
   */
  findPiiRedactionSpendDays(input: { fromMs: number; toMs: number }): Promise<{
    days: GatewayPiiRedactionSpendDay[];
    unreadServers: number;
  }>;

  /**
   * The confirmed rows `sumSpendNanoUsdByRequestType` sums, one page at a time, for a copy that
   * needs each request (ADR-174 decision 17). An empty page where there is no spend source.
   */
  listConfirmedSpendByRequestType(
    input: GatewayConfirmedSpendQuery,
  ): Promise<GatewayConfirmedSpendPage>;

  /**
   * One page of the spend-event ledger for a project, newest first, with
   * virtual-key names resolved. With no ClickHouse spend source the page is
   * empty and `clickHouseDisabled`, so a door renders disabled rather than zero.
   */
  listSpendEventsPage(input: GatewaySpendEventsPageQuery): Promise<GatewaySpendEventPage>;
  /**
   * Spend events across these tenants in these statuses, newest first by occurrence
   * then request id; an empty page where this deployment has no spend source.
   */
  listSpendEventsAcrossTenants(
    input: GatewaySpendEventsAcrossTenantsQuery,
  ): Promise<GatewaySpendEventsAcrossTenantsPage>;
  /** One request's spend row across these tenants, null when none holds it. */
  findSpendEventAcrossTenants(
    input: GatewaySpendEventAcrossTenantsQuery,
  ): Promise<SpendEventRow | null>;
  /**
   * The metered lane per UTC day across these tenants' ledgers, inclusive days,
   * oldest first; none for no tenants or no ledger. Main's governance
   * `sumDaysForOrganizationProjects`, served by the ledger's owner.
   */
  findSpendDaysForOrganizationProjects(input: {
    tenantIds: readonly string[];
    fromDay: string;
    toDay: string;
  }): Promise<GatewaySpendDay[]>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<GatewayUsageCount>;
  /**
   * Requests in `[since, until)` per project, UTC day, virtual key and provider row.
   * The projects are one organization's, read as one set.
   */
  findDailyKeySpend(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<GatewayDailyKeySpend[]>;
  /**
   * Staff investigation reads (ADR-202): each key's dispatch chain as its config bundle resolves
   * it. Ids of another organization's keys, or of no key, are left out.
   */
  findKeyDispatchChains(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
  }): Promise<GatewayKeyDispatchChain[]>;
  /** Every key of the organization scoped to, or tracing into, one project, oldest first. */
  findVirtualKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<GatewayProjectKeyRef[]>;
  /**
   * Staff investigation reads (ADR-202): the keys among these ids in any organization, oldest
   * first. An id no key has is left out.
   */
  findVirtualKeyOpsFacts(input: { ids: readonly string[] }): Promise<GatewayVirtualKeyOpsFacts[]>;
  /**
   * Staff investigation reads (ADR-202): which of these provider rows a live key (not revoked,
   * disabled or expired, product-managed ones included) of the organization dispatches to.
   */
  getLiveKeyProviderUse(input: {
    organizationId: string;
    modelProviderIds: readonly string[];
  }): Promise<GatewayLiveKeyProviderUse>;
  /** One user's principal-scope ledger totals and most-used model (main's personal usage). */
  getPrincipalSpendSummary(input: {
    projectId: string;
    userId: string;
    window: GatewayPrincipalSpendWindow;
  }): Promise<GatewayPrincipalSpendSummary>;
  /** One user's principal-scope ledger spend per UTC day, oldest first. */
  findPrincipalDailySpend(input: {
    projectId: string;
    userId: string;
    window: GatewayPrincipalSpendWindow;
  }): Promise<GatewayPrincipalDailySpend[]>;
  /** One user's principal-scope ledger spend per model, most spent first. */
  findPrincipalModelSpend(input: {
    projectId: string;
    userId: string;
    window: GatewayPrincipalSpendWindow;
  }): Promise<GatewayPrincipalModelSpend[]>;
}

export const GatewayApi = moduleApi<GatewayApi>()("gateway");
