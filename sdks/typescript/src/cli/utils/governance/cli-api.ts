/**
 * Thin REST client for governance endpoints used by the `langwatch governance ...` CLI
 * namespace.
 */

import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { buildRequestHeaders, buildSdkIdentityHeaders } from "@/internal/api/request-headers";

import { normalizeEndpoint } from "../../../internal/endpoint";
import {
  type LoginElsewhere,
  loginElsewhereMessage,
  loginMadeElsewhere,
  resolvePersonCredentials,
} from "../apiKey";
import { type GovernanceConfig, isLoggedIn, loadConfig } from "./config";
import type { PlatformToolPolicyMap } from "./platform-tool-policy";
import {
  canRefreshSession,
  refreshSession,
  refreshSessionIfExpired,
  type SessionRefreshDeps,
} from "./session-refresh";

export interface IngestionSourceSummary {
  id: string;
  name: string;
  sourceType: string;
  description: string | null;
  status: string;
  lastEventAt: string | null;
  createdAt: string;
  archivedAt: string | null;
}

export interface ActivityEventDetailRow {
  eventId: string;
  eventType: string;
  actor: string;
  action: string;
  target: string;
  costUsd: number;
  tokensInput: number;
  tokensOutput: number;
  eventTimestampIso: string;
  ingestedAtIso: string;
  rawPayload: string;
}

export interface SourceHealthMetrics {
  events24h: number;
  events7d: number;
  events30d: number;
  lastSuccessIso: string | null;
}

export interface GovernanceSetupState {
  hasPersonalVKs: boolean;
  hasRoutingPolicies: boolean;
  hasIngestionSources: boolean;
  hasAnomalyRules: boolean;
  hasRecentActivity: boolean;
  governanceActive: boolean;
}

/**
 * The CLI's fallback governance error — thrown for a failure the platform did NOT name (a
 * bare status, an OAuth `error_description`, a proxy's text) and for the CLI's own
 * It carries the ADR-045 handled-error surface — the `isLangWatchHandledError`
 */
export class GovernanceCliError extends Error {
  /** Brands this for `handledErrorFromThrown` — see the SDK's LangWatchHandledError. */
  readonly isLangWatchHandledError = true as const;
  /** Local precondition failures are never retried unchanged. */
  readonly retryable = false;
  /** ADR-045 handled-error status; equals {@link status}, read by the render pipeline. */
  readonly httpStatus: number;
  /** Domain context, if any. Empty for the CLI's own client-side failures. */
  readonly meta: Record<string, unknown>;

  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    options: { meta?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "GovernanceCliError";
    this.httpStatus = status;
    this.meta = options.meta ?? {};
  }
}

/**
 * Whether a governance call failed because this device's session is dead: `requestREST`
 * retries a spent token on its own, so a 401 reaching a caller means the device is signed out
 * until `langwatch login --device` runs again — different from an unreachable platform.
 */
export function isExpiredSession(error: unknown): boolean {
  return error instanceof GovernanceCliError && error.status === 401;
}

/**
 * The ADR-045 error path for a non-2xx governance response. Before throwing the
 * CLI's own {@link GovernanceCliError}, hand the parsed body to `throwIfHandledError`:
 * when the platform NAMED the failure (a domain-error envelope) that raises a typed
 */
function throwGovernanceHttpError({
  operation,
  status,
  body,
  code,
  message,
}: {
  operation: string;
  status: number;
  body: unknown;
  code: string;
  message: string;
}): never {
  throwIfHandledError({ operation, error: body, status, message });
  throw new GovernanceCliError(status, code, message);
}

export interface CliApiOptions {
  fetchImpl?: typeof fetch;
  /** Seams for the automatic session refresh. Tests only. */
  refreshDeps?: SessionRefreshDeps;
  /**
   * Abort the request after this many milliseconds. Set it on any call a user is waiting
   * behind: without it a connection that opens and never answers holds the CLI forever,
   * since fetch has no default timeout of its own.
   */
  timeoutMs?: number;
  /** Seam for the management door's credentials (the login key and its project). Tests only. */
  managementCredentials?: () => Promise<ManagementCredentials>;
}

/** What the management REST door authenticates with: the login key, acting in a project. */
export interface ManagementCredentials {
  apiKey: string;
  endpoint: string;
  projectId?: string;
}

/** Copy shown when the session cannot be recovered without a fresh login. */
export const SESSION_EXPIRED_MESSAGE = "Session expired, run `langwatch login --device` again";

/**
 * Send an authenticated control-plane request, keeping the device session alive around it.
 */
async function authorizedFetch(
  cfg: GovernanceConfig,
  url: string,
  init: (token: string) => RequestInit,
  opts: CliApiOptions,
): Promise<Response> {
  const f = opts.fetchImpl ?? fetch;
  const deps: SessionRefreshDeps = {
    fetchImpl: opts.fetchImpl,
    ...opts.refreshDeps,
  };
  // Each attempt gets its own signal: one shared deadline would arm the
  // clock before the refresh round-trip and abort the retry early.
  const send = () =>
    f(url, {
      ...init(cfg.access_token!),
      ...(opts.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(opts.timeoutMs) }),
    });
  await refreshSessionIfExpired(cfg, deps);

  const res = await send();
  if (res.status !== 401 || !canRefreshSession(cfg)) return res;

  const outcome = await refreshSession(cfg, deps);
  if (outcome.status !== "refreshed") return res;
  // Replaying a POST/PUT/DELETE here is safe only because every
  // control-plane handler validates the bearer before it touches state, so
  // a 401 first attempt cannot have committed a write. That argument is
  // specific to 401: do not widen this retry to statuses such as 409 or 5xx,
  // which can follow a partially applied write.
  return send();
}

async function getJSON<T>(
  cfg: GovernanceConfig,
  path: string,
  opts: CliApiOptions = {},
): Promise<T> {
  if (!cfg.access_token) {
    throw new GovernanceCliError(
      401,
      "not_logged_in",
      "Not logged in. Run `langwatch login --device` first.",
    );
  }
  const url = normalizeEndpoint(cfg.control_plane_url) + path;
  const res = await authorizedFetch(
    cfg,
    url,
    (token) => ({
      method: "GET",
      headers: {
        ...buildSdkIdentityHeaders({ surface: "cli" }),
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    }),
    opts,
  );
  if (res.status === 401) {
    const body = await res.json().catch(() => undefined);
    throwGovernanceHttpError({
      operation: `GET ${path}`,
      status: 401,
      body,
      code: "unauthorized",
      message: SESSION_EXPIRED_MESSAGE,
    });
  }
  if (res.status === 402) {
    const body = (await res.json().catch(() => ({}))) as {
      error_description?: string;
      upgrade_url?: string;
    };
    const description = body.error_description ?? "This feature requires an Enterprise plan";
    const upgrade = body.upgrade_url
      ? `\n\n  Upgrade your organization at:\n    ${body.upgrade_url}`
      : "";
    throwGovernanceHttpError({
      operation: `GET ${path}`,
      status: 402,
      body,
      code: "payment_required",
      message: `${description}${upgrade}`,
    });
  }
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as {
      error_description?: string;
    };
    throwGovernanceHttpError({
      operation: `GET ${path}`,
      status: 404,
      body,
      code: "not_found",
      message: body.error_description ?? "Not found",
    });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throwGovernanceHttpError({
      operation: `GET ${path}`,
      status: res.status,
      body,
      code: "other",
      message: `${res.status} ${body.slice(0, 200)}`,
    });
  }
  return (await res.json()) as T;
}

export async function listIngestionSources(
  cfg: GovernanceConfig,
  options: { includeArchived?: boolean } & CliApiOptions = {},
): Promise<IngestionSourceSummary[]> {
  const qs = options.includeArchived ? "?include_archived=1" : "";
  const body = await getJSON<{ sources: IngestionSourceSummary[] }>(
    cfg,
    `/api/auth/cli/governance/ingest/sources${qs}`,
    options,
  );
  return body.sources;
}

export async function getEventsForSource(
  cfg: GovernanceConfig,
  sourceId: string,
  options: { limit?: number; beforeIso?: string } & CliApiOptions = {},
): Promise<ActivityEventDetailRow[]> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.beforeIso) params.set("before_iso", options.beforeIso);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const body = await getJSON<{ events: ActivityEventDetailRow[] }>(
    cfg,
    `/api/auth/cli/governance/ingest/sources/${encodeURIComponent(sourceId)}/events${qs}`,
    options,
  );
  return body.events;
}

export async function getSourceHealth(
  cfg: GovernanceConfig,
  sourceId: string,
  options: CliApiOptions = {},
): Promise<{
  source: { id: string; name: string; status: string };
  health: SourceHealthMetrics;
}> {
  return getJSON(
    cfg,
    `/api/auth/cli/governance/ingest/sources/${encodeURIComponent(sourceId)}/health`,
    options,
  );
}

export async function getGovernanceStatus(
  cfg: GovernanceConfig,
  options: CliApiOptions = {},
): Promise<{ setup: GovernanceSetupState }> {
  return getJSON(cfg, `/api/auth/cli/governance/status`, options);
}

/**
 * A coding assistant the member can run via `langwatch <slug>`. Sourced from
 * the org's published coding_assistant catalog tiles, so the CLI only offers
 * tools the org actually publishes.
 */
export interface CliBootstrapTool {
  slug: string;
  displayName: string;
}

/**
 * A model provider the member can mint a personal virtual key for. Sourced
 * from the org's published model_provider catalog tiles. Distinct from a
 * tool: a provider backs a virtual key, a tool is a coding assistant you run.
 */
export interface CliBootstrapProvider {
  name: string;
  displayName: string;
  configured: boolean;
}

export interface CliBootstrapBudget {
  monthlyLimitUsd: number | null;
  monthlyUsedUsd: number;
  period: string;
}

export interface CliBootstrapResponse {
  /**
   * Coding assistants the member can run via `langwatch <slug>`. Empty when the org has
   * published no coding-assistant tiles; the ceremony then falls back to its built-in
   * default wrapper list. `undefined` on legacy servers without the field (same fallback).
   */
  tools?: CliBootstrapTool[];
  providers: CliBootstrapProvider[];
  /**
   * Provider families (e.g. "openai") for which the org has a live, enabled credential the
   * caller can reach - independent of whether a model_provider catalog tile was published.
   */
  gatewayProviders?: string[];
  budget: CliBootstrapBudget;
  /**
   * Server-authoritative gateway base URL. Sourced from the backend's `LW_GATEWAY_BASE_URL`
   * (or its self-hosted/SaaS-aware fallback).
   */
  gatewayUrl?: string;
  /**
   * First org admin's email (by createdAt). Rendered as a mailto in wrapper preflight
   * failure messages so non-admin users get a real contact path instead of a vague "ask your
   * admin".
   */
  adminEmail?: string | null;
  /**
   * Per-(org, tool) path policy map (claude/codex/gemini/opencode/cursor → {allowVk,
   * allowOtelDirect}). The CLI caches this into `cfg.tool_policies` so the wrapper gates
   * path selection on the org's admin choices.
   */
  toolPolicies?: PlatformToolPolicyMap;
}

/**
 * Fetch the Storyboard Screen 4 ceremony enrichment data — inheritable providers + the
 * user's effective monthly budget.
 */
export async function getCliBootstrap(
  cfg: GovernanceConfig,
  options: CliApiOptions = {},
): Promise<CliBootstrapResponse | null> {
  try {
    return await getJSON<CliBootstrapResponse>(cfg, `/api/auth/cli/bootstrap`, options);
  } catch (err) {
    if (err instanceof GovernanceCliError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * One budget that binds the user's key, labelled with its scope. Wire
 * shape of `GET /api/auth/cli/budget-overview` items (which mirrors the
 * tRPC `api.user.budgetOverview` procedure byte-for-byte).
 */
export interface BudgetOverviewItem {
  id: string;
  name: string;
  /** e.g. "whole organization budget", "personal budget". */
  scopePhrase: string;
  /** "MONTH" | "WEEK" | "DAY" | "HOUR" | "MINUTE" | "TOTAL". */
  window: string;
  limitUsd: string;
  spentUsd: string;
  /** Display name when the budget counts a single provider only. */
  providerLabel: string | null;
  /** ISO timestamp of the next reset; null for TOTAL windows. */
  resetsAt: string | null;
  isPerMember: boolean;
}

export interface BudgetOverviewResponse {
  /**
   * False when the org gives this user no member-facing gateway path
   * (governance flag off / not a member): render nothing budget-related.
   */
  gatewayAccess: boolean;
  reason?: string;
  /** Most binding first; empty when no budget applies. */
  budgets: BudgetOverviewItem[];
}

/**
 * Fetch every budget that binds the user's key for the login epilogue.
 * Returns null on 404 (older server without the endpoint) so the caller
 * can fall back to the /bootstrap collapsed budget line.
 */
export async function getBudgetOverview(
  cfg: GovernanceConfig,
  options: CliApiOptions = {},
): Promise<BudgetOverviewResponse | null> {
  try {
    return await getJSON<BudgetOverviewResponse>(cfg, `/api/auth/cli/budget-overview`, options);
  } catch (err) {
    if (err instanceof GovernanceCliError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

// ── Public REST: /api/v1/governance/* ─────────────────────────────────────────
//
// IngestionTemplate CRUD Hono routes. Wire shape is snake_case in/out.
// All calls send X-LangWatch-Surface: cli per @audit-uniform.

export interface IngestionTemplateRow {
  id: string;
  organization_id: string | null;
  slug: string;
  source_type: string;
  display_name: string;
  description: string | null;
  icon_asset: string | null;
  credential_schema: string | null;
  ottl_rules: string;
  platform_published: boolean;
  enabled: boolean;
}

type RestMethod = "GET" | "POST" | "PATCH" | "DELETE";

async function requestREST<T>(
  cfg: GovernanceConfig,
  method: RestMethod,
  path: string,
  options: { body?: unknown } & CliApiOptions = {},
): Promise<T> {
  if (!cfg.access_token) {
    throw new GovernanceCliError(
      401,
      "not_logged_in",
      "Not logged in. Run `langwatch login --device` first.",
    );
  }
  const url = normalizeEndpoint(cfg.control_plane_url) + path;
  const buildInit = (token: string): RequestInit => {
    const headers: Record<string, string> = {
      ...buildSdkIdentityHeaders({ surface: "cli" }),
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    return {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    };
  };
  const res = await authorizedFetch(cfg, url, buildInit, options);
  return readRestAnswer<T>({ res, method, path });
}

/**
 * Sends a request to the management door (`/api/v1/...`), which takes an API key and the project
 * it acts in, not the device access token: the login key, in the personal project, as every other
 * `/api/v1` command sends. The organization answers the same from any of its projects.
 */
async function requestManagementREST<T>(
  method: RestMethod,
  path: string,
  options: { body?: unknown } & CliApiOptions = {},
): Promise<T> {
  const credentials = await (options.managementCredentials ?? managementCredentialsFromLogin)();
  const headers: Record<string, string> = {
    ...buildRequestHeaders({ apiKey: credentials.apiKey, projectId: credentials.projectId }),
    Accept: "application/json",
    ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
  };
  const res = await (options.fetchImpl ?? fetch)(normalizeEndpoint(credentials.endpoint) + path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    ...(options.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(options.timeoutMs) }),
  });
  return readRestAnswer<T>({ res, method, path });
}

async function managementCredentialsFromLogin(): Promise<ManagementCredentials> {
  const elsewhere = loginMadeElsewhere();
  return managementCredentialsOrRefusal({
    elsewhere,
    credentials: elsewhere ? undefined : await resolvePersonCredentials(),
    isSignedIn: isLoggedIn(loadConfig()),
  });
}

/**
 * The login key and the project it acts in, or the refusal that says why there is none. A missing
 * project is refused rather than left to `LANGWATCH_PROJECT_ID`, which may name another org's.
 */
export function managementCredentialsOrRefusal({
  elsewhere,
  credentials,
  isSignedIn,
}: {
  elsewhere: LoginElsewhere | undefined;
  credentials: ManagementCredentials | undefined;
  isSignedIn: boolean;
}): ManagementCredentials & { projectId: string } {
  if (elsewhere) {
    throw new GovernanceCliError(
      401,
      "login_endpoint_mismatch",
      loginElsewhereMessage({ ...elsewhere, canUseApiKey: false }),
    );
  }
  if (!credentials) {
    throw new GovernanceCliError(
      401,
      "not_logged_in",
      isSignedIn
        ? "This device login holds no login key. Run `langwatch login --device` again."
        : "Not logged in. Run `langwatch login --device` first.",
    );
  }
  if (!credentials.projectId) {
    throw new GovernanceCliError(
      409,
      "personal_project_unknown",
      "Your personal project could not be read, so the request would name no project. Run `langwatch login --device` again.",
    );
  }
  return { ...credentials, projectId: credentials.projectId };
}

/** Reads a REST answer, raising the failure the platform named. */
async function readRestAnswer<T>({
  res,
  method,
  path,
}: {
  res: Response;
  method: RestMethod;
  path: string;
}): Promise<T> {
  if (res.status === 204) return undefined as T;
  if (res.status === 401) {
    const body = await res.json().catch(() => undefined);
    throwGovernanceHttpError({
      operation: `${method} ${path}`,
      status: 401,
      body,
      code: "unauthorized",
      message: SESSION_EXPIRED_MESSAGE,
    });
  }
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; code?: string };
    };
    throwGovernanceHttpError({
      operation: `${method} ${path}`,
      status: 403,
      body,
      code: body.error?.code ?? "forbidden",
      message: body.error?.message ?? "Forbidden",
    });
  }
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throwGovernanceHttpError({
      operation: `${method} ${path}`,
      status: 404,
      body,
      code: "not_found",
      message: body.error?.message ?? "Not found",
    });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throwGovernanceHttpError({
      operation: `${method} ${path}`,
      status: res.status,
      body,
      code: "other",
      message: `${res.status} ${body.slice(0, 200)}`,
    });
  }
  return (await res.json()) as T;
}

// Ingestion key minting ------------------------------------------------------

/**
 * Mint a personal-project ingest-only ApiKey (the `ik-lw-<...>` shape) for a wrapped tool.
 * Returns the plaintext key (shown once) plus the OTLP endpoint the caller should point
 * the tool's exporter at.
 */
export async function mintIngestionKey(
  cfg: GovernanceConfig,
  sourceType: string,
  options: CliApiOptions = {},
): Promise<{ token: string; prefix: string; endpoint: string }> {
  return requestREST<{ token: string; prefix: string; endpoint: string }>(
    cfg,
    "POST",
    "/api/auth/cli/governance/ingestion-key",
    { ...options, body: { source_type: sourceType } },
  );
}

/**
 * Mint an ingest key scoped to a team project (id or slug within the caller's org). Unlike
 * the personal mint, the server creates an ADDITIONAL key per device instead of rotating,
 * so several machines can be instrumented against the same project.
 */
export async function mintProjectIngestionKey(
  cfg: GovernanceConfig,
  {
    sourceType,
    project,
    deviceLabel,
  }: { sourceType: string; project: string; deviceLabel?: string },
  options: CliApiOptions = {},
): Promise<{
  token: string;
  prefix: string;
  endpoint: string;
  project: { id: string; slug: string; name: string };
}> {
  return requestREST(cfg, "POST", "/api/auth/cli/governance/ingestion-key", {
    ...options,
    body: {
      source_type: sourceType,
      project,
      ...(deviceLabel ? { device_label: deviceLabel } : {}),
    },
  });
}

/**
 * Issue the personal virtual key on demand. Called at the moment a tool actually resolves
 * to the gateway path with no VK stored; login no longer auto-issues one, so
 * subscription-only users never create VKs.
 */
export async function issuePersonalVirtualKey(
  cfg: GovernanceConfig,
  { deviceLabel }: { deviceLabel?: string } = {},
  options: CliApiOptions = {},
): Promise<{ id: string; secret: string; prefix: string }> {
  return requestREST(cfg, "POST", "/api/auth/cli/virtual-key", {
    ...options,
    body: deviceLabel ? { device_label: deviceLabel } : {},
  });
}

/**
 * Extracts the 16-char lookupId from an ingestion token. Token format: `ik-lw-{16-char
 * lookupId}_{secret}`. Returns the lookupId string, or undefined when the token doesn't
 * match the expected format (older token shapes, malformed cache entries).
 */
export function extractLookupIdFromToken(token: string): string | undefined {
  const match = /^ik-lw-([^_]+)_/.exec(token);
  return match?.[1];
}

// Ingestion key listing -------------------------------------------------------

/**
 * Lists all live (non-revoked) personal-project ingestion keys for the caller's org. Used
 * as a cache-liveness preflight (#4755): before reusing a locally cached token, the
 * wrapper calls this to confirm the key is still active.
 */
export async function listIngestionKeys(
  cfg: GovernanceConfig,
  options: CliApiOptions = {},
): Promise<{ sourceType: string; lookupId: string }[]> {
  const body = await requestREST<{
    keys: {
      source_type: string;
      lookup_id: string;
      ingestion_template_id: string | null;
    }[];
  }>(cfg, "GET", "/api/auth/cli/governance/ingestion-keys", options);
  return body.keys.map((k) => ({
    sourceType: k.source_type,
    lookupId: k.lookup_id,
  }));
}

/**
 * Why a key was revoked, as the server records it: `user`/`session`/
 * `expired`/`offboarded`/`rotation`/`suspended` name the cause; `cap` is
 * from an older server's per-tool cap.
 */
export type IngestionKeyRevocationCause =
  | "user"
  | "rotation"
  | "session"
  | "expired"
  | "offboarded"
  | "cap"
  | "suspended";

export interface IngestionKeyDescription {
  /** `unknown` is also what a key of another user reads as. */
  status: "live" | "revoked" | "unknown";
  sourceType?: string;
  /** Null for a live key, and for one revoked before the cause was recorded. */
  revocationCause: IngestionKeyRevocationCause | null;
}

/**
 * What became of one of the caller's own ingestion keys. The hook's
 * self-heal asks this before re-minting a rejected key: person-revoked
 * stays dead, session/rotation-replaced re-mints. Pre-route server 404s as `unknown`.
 */
export async function describeIngestionKey(
  cfg: GovernanceConfig,
  lookupId: string,
  options: CliApiOptions = {},
): Promise<IngestionKeyDescription> {
  try {
    const body = await requestREST<{
      status: "live" | "revoked" | "unknown";
      source_type?: string;
      revocation_cause?: IngestionKeyRevocationCause | null;
    }>(
      cfg,
      "GET",
      `/api/auth/cli/governance/ingestion-keys/${encodeURIComponent(lookupId)}`,
      options,
    );
    return {
      status: body.status,
      sourceType: body.source_type,
      revocationCause: body.revocation_cause ?? null,
    };
  } catch (error) {
    if (error instanceof GovernanceCliError && error.status === 404) {
      return { status: "unknown", revocationCause: null };
    }
    throw error;
  }
}

// IngestionTemplate verbs ----------------------------------------------------

export async function adminListIngestionTemplates(
  options: CliApiOptions = {},
): Promise<IngestionTemplateRow[]> {
  const body = await requestManagementREST<{ data: IngestionTemplateRow[] }>(
    "GET",
    "/api/v1/governance/ingestion-templates/admin",
    options,
  );
  return body.data;
}

export async function getIngestionTemplate(
  id: string,
  options: CliApiOptions = {},
): Promise<IngestionTemplateRow> {
  const body = await requestManagementREST<{ ingestion_template: IngestionTemplateRow }>(
    "GET",
    `/api/v1/governance/ingestion-templates/${encodeURIComponent(id)}`,
    options,
  );
  return body.ingestion_template;
}

export async function createIngestionTemplate(
  input: {
    source_type: string;
    display_name: string;
    description?: string;
    icon_asset?: string;
    credential_schema?: "otlp_token" | "static_api_key" | "agent_id" | null;
    ottl_rules?: string;
  },
  options: CliApiOptions = {},
): Promise<IngestionTemplateRow> {
  const body = await requestManagementREST<{ ingestion_template: IngestionTemplateRow }>(
    "POST",
    "/api/v1/governance/ingestion-templates",
    { ...options, body: input },
  );
  return body.ingestion_template;
}

export async function updateIngestionTemplateOttlRules(
  id: string,
  ottlRules: string,
  options: CliApiOptions = {},
): Promise<IngestionTemplateRow> {
  const body = await requestManagementREST<{ ingestion_template: IngestionTemplateRow }>(
    "PATCH",
    `/api/v1/governance/ingestion-templates/${encodeURIComponent(id)}/ottl-rules`,
    { ...options, body: { ottl_rules: ottlRules } },
  );
  return body.ingestion_template;
}

export async function archiveIngestionTemplate(
  id: string,
  options: CliApiOptions = {},
): Promise<{ archived: true }> {
  return requestManagementREST<{ archived: true }>(
    "DELETE",
    `/api/v1/governance/ingestion-templates/${encodeURIComponent(id)}`,
    { ...options },
  );
}

export async function cloneIngestionTemplateFromPlatform(
  sourceTemplateId: string,
  options: CliApiOptions = {},
): Promise<IngestionTemplateRow> {
  const body = await requestManagementREST<{ ingestion_template: IngestionTemplateRow }>(
    "POST",
    "/api/v1/governance/ingestion-templates/clone",
    {
      ...options,
      body: { source_template_id: sourceTemplateId },
    },
  );
  return body.ingestion_template;
}
