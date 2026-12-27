import {
  CURSOR_WALK_PAGE_SIZE,
  collectCursorPages,
  walkCursorPages,
} from "@/client-sdk/services/_shared/collect-cursor-pages";
import { formatApiErrorForOperation } from "@/client-sdk/services/_shared/format-api-error";
import {
  idempotentCreateInit,
  mutationInit,
  type IdempotentCreateOptions,
  type MutationOptions,
  type ObservedRequestInit,
} from "@/client-sdk/services/_shared/mutation-options";
import { readFailedBody } from "@/client-sdk/services/_shared/read-failed-body";
import { throwIfHandledError } from "@/client-sdk/services/_shared/throw-handled-error";
import { buildSdkIdentityHeaders } from "@/internal/api/request-headers";
import { requestedProject, scopedApiKey, scopedProjectId } from "@/internal/credentialContext";
import { resolveEndpoint } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

export type VirtualKeyScopeType = "organization" | "team" | "project";

export interface VirtualKeyScope {
  scope_type: VirtualKeyScopeType;
  scope_id: string;
}

export type VirtualKeyRoutingMode = "none" | "fallback_all" | "policy";

/**
 * The snake DTO the server returns (`toVirtualKeySnakeDto`). The token
 * format is `vk-lw-<ulid>` with no live/test discriminator; the gateway
 * never branches on environment, so there is no env field.
 */
export interface VirtualKey {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  /** `disabled` is the reversible stop; `revoked` is terminal. */
  status: "active" | "disabled" | "revoked";
  /** "langy" marks a product-managed key; customers can only mint "user". */
  purpose: "user" | "langy";
  /** e.g. "vk-lw-01HZX9" — the only secret material kept after creation. */
  display_prefix: string;
  principal_user_id: string | null;
  /**
   * Where this key's traces and costs land. Not a scope: it grants no access to the key.
   * Decided when the key is written and stored on it, so editing what the key is scoped to
   * never moves it. Null only on a pre-existing key with no governance project fallback.
   */
  trace_project_id: string | null;
  /**
   * True when the project in `trace_project_id` has been deleted. The key
   * goes on sending its traces there, so the data stays whole and
   * reappears if the project is restored, and traffic is never refused.
   */
  trace_project_archived: boolean;
  scopes: VirtualKeyScope[];
  routing_policy_id: string | null;
  routing_mode: VirtualKeyRoutingMode;
  config: Record<string, unknown>;
  revision: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /**
   * When the key stops serving, or null for a key that never expires. Requests presented
   * after this moment are refused with `virtual_key_expired`. `status` stays "active" past
   * the date, so read this field to tell an expired key apart, not status.
   */
  expires_at: string | null;
  /**
   * The key's own provider credential, or null. Write-only: reads show its kind,
   * base URL and models, never the secret.
   */
  provider_credential?: VirtualKeyProviderCredentialSummary | null;
}

export type VirtualKeyProviderCredentialKind =
  | "anthropic"
  | "openai"
  | "gemini"
  | "openrouter"
  | "azure-openai"
  | "bedrock"
  | "anthropic-compatible"
  | "openai-compatible";

export interface VirtualKeyProviderCredentialSummary {
  kind: VirtualKeyProviderCredentialKind;
  base_url: string | null;
  models: string[] | null;
  updated_at: string;
}

/**
 * A key's own provider credential. The key then routes only to it, never to
 * the project, team or organization model providers.
 */
export type VirtualKeyProviderCredentialInput =
  | {
      kind: "anthropic" | "gemini" | "openrouter";
      api_key: string;
      models?: string[];
    }
  | {
      kind: "openai";
      api_key: string;
      /** The OpenAI address to call, such as `https://eu.api.openai.com/v1`. Default: `https://api.openai.com`. */
      base_url?: string;
      models?: string[];
    }
  | {
      kind: "azure-openai";
      api_key: string;
      endpoint: string;
      api_version: string;
      api_gateway_base_url?: string;
      models?: string[];
    }
  | {
      kind: "bedrock";
      region: string;
      access_key_id: string;
      secret_access_key: string;
      session_token?: string;
      models?: string[];
    }
  | {
      kind: "anthropic-compatible" | "openai-compatible";
      base_url: string;
      api_key?: string;
      models?: string[];
    };

/**
 * The cap a key carries on itself, created atomically with the key. Only
 * the calendar windows a person reasons about; string amounts survive
 * JSON round-trips without float drift (numbers are stringified).
 */
export interface VirtualKeyBudgetInput {
  limit_usd: string | number;
  window: "day" | "week" | "month";
  on_breach?: "block" | "warn";
  name?: string;
}

export interface CreateVirtualKeyInput {
  name: string;
  description?: string;
  principal_user_id?: string | null;
  /** Defaults to the caller's project when omitted. */
  scopes?: VirtualKeyScope[];
  /**
   * Explicit trace destination for org- and team-owned keys; requires
   * `virtualKeys:manage` on that project. NOT a scope.
   */
  trace_project_id?: string | null;
  routing_policy_id?: string | null;
  routing_mode?: VirtualKeyRoutingMode;
  /**
   * When the key stops serving, as an ISO 8601 instant. Omit it and the key
   * never expires. A date already in the past is refused.
   */
  expires_at?: string;
  /** Optional cap created atomically with the key. */
  budget?: VirtualKeyBudgetInput | null;
  config?: Record<string, unknown>;
  /**
   * Your own identifier for this key, unique within the organization. Lets
   * you look the key up by the id your system already has instead of storing
   * ours alongside it.
   */
  external_id?: string | null;
  /**
   * Free-form string labels, up to 40 of them. Sent WHOLE on an update: the
   * map you pass replaces the stored one rather than merging into it, and
   * `{}` clears it.
   */
  metadata?: Record<string, string>;
  /**
   * Withhold the secret from the response and get a one-time reveal id instead. The secret is
   * parked for 24 hours and served once, to the person the key is for, through the LangWatch app;
   * the caller never holds it.
   */
  reveal_once?: boolean;
  /** The key's own provider credential: the key then routes only to it. */
  provider_credential?: VirtualKeyProviderCredentialInput;
}

export interface UpdateVirtualKeyInput {
  name?: string;
  description?: string | null;
  scopes?: VirtualKeyScope[];
  trace_project_id?: string | null;
  routing_policy_id?: string | null;
  routing_mode?: VirtualKeyRoutingMode;
  /**
   * Undefined leaves the expiration alone; null clears it, so the key never
   * expires; an ISO 8601 instant moves it. An expired key accepts this edit
   * like any other, which is how it goes back into service.
   */
  expires_at?: string | null;
  /** Undefined leaves the cap alone; a value upserts it; null archives it. */
  budget?: VirtualKeyBudgetInput | null;
  config?: Record<string, unknown>;
  /**
   * Your own identifier for this key, unique within the organization. Lets
   * you look the key up by the id your system already has instead of storing
   * ours alongside it.
   */
  external_id?: string | null;
  /**
   * Free-form string labels, up to 40 of them. Sent WHOLE on an update: the
   * map you pass replaces the stored one rather than merging into it, and
   * `{}` clears it.
   */
  metadata?: Record<string, string>;
  /** Undefined keeps the key's own credential; a value replaces it in place; null clears it. */
  provider_credential?: VirtualKeyProviderCredentialInput | null;
}

export interface VirtualKeyWithSecret {
  virtual_key: VirtualKey;
  secret: string;
}

/** What a create with `reveal_once` answers: the id that reads the secret once. */
export interface VirtualKeyWithReveal {
  virtual_key: VirtualKey;
  reveal_id: string;
  /** The display prefix, safe to show in place of the secret. */
  preview: string;
}

/** One page of the virtual-key listing, exactly as the wire serves it. */
export interface VirtualKeyPage {
  data: VirtualKey[];
  /**
   * Pass back as `cursor` for the next page. Null means the walk is exhausted. Neither page
   * length tells you anything here: visibility is applied to each page AFTER it is read, so
   * a page can hold fewer rows than `limit` with more still to come.
   */
  next_cursor: string | null;
}

/** Aggregate spend for one key over a window, from the cost path. */
export interface VirtualKeySpendSummary {
  virtual_key_id: string;
  spent_usd: string;
  requests: number;
  /** Epoch milliseconds, the unit every spend surface takes and returns. */
  window: { from: number; to: number };
}

export class VirtualKeysApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "VirtualKeysApiError";
  }
}

/**
 * Client for the gateway virtual-key surface (/api/gateway/v1). Entity types and the
 * create/update bodies mirror the wire verbatim (lowercase snake_case); call options this
 * SDK invents (filters, per-call behaviour, action arguments) are camelCase like the rest.
 */
export class VirtualKeysApiService {
  private readonly endpoint: string;
  private readonly apiKey: string;
  /** The project the caller asked for. Sent on every request, where it narrows what is read. */
  private readonly projectId: string | undefined;
  /** Where a key created with no scope lands: the project asked for, else the one resolved. */
  private readonly defaultProjectId: string | undefined;

  constructor(config?: { endpoint?: string; apiKey?: string; projectId?: string }) {
    this.endpoint = resolveEndpoint(config?.endpoint);
    this.apiKey = config?.apiKey ?? scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
    const resolved = scopedProjectId();
    this.projectId =
      config?.projectId ??
      (requestedProject() === undefined ? undefined : resolved) ??
      process.env.LANGWATCH_PROJECT_ID;
    this.defaultProjectId = this.projectId ?? resolved;
  }

  private mergedHeaders(extra: HeadersInit | undefined): Headers {
    const merged = new Headers(this.headers());
    new Headers(extra).forEach((value, key) => merged.set(key, value));
    return merged;
  }

  private headers(): Record<string, string> {
    return {
      ...buildSdkIdentityHeaders(),
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      // Only a project the caller asked for (`--project`, then the environment) is named here.
      // Without one, a key that reaches several projects answers for every virtual key it can
      // see, and a project key self-scopes.
      ...(this.projectId ? { "X-Project-Id": this.projectId } : {}),
    };
  }

  private async request<T>(
    operation: string,
    path: string,
    init?: ObservedRequestInit,
  ): Promise<T> {
    const response = await langwatchFetch(`${this.endpoint}${path}`, {
      ...init,
      // A hung control plane must fail the command, not freeze it.
      signal: init?.signal ?? AbortSignal.timeout(30_000),
      headers: this.mergedHeaders(init?.headers),
    });
    if (!response.ok) {
      const parsedBody = await readFailedBody(response);
      const message = formatApiErrorForOperation({
        operation,
        error: parsedBody,
        options: { status: response.status },
      });
      throwIfHandledError({
        operation,
        error: parsedBody,
        status: response.status,
        message,
      });
      throw new VirtualKeysApiError(message, operation, parsedBody, response.status);
    }
    init?.onResponse?.(response);
    return (await response.json()) as T;
  }

  /**
   * ONE page of the virtual keys visible to the caller, newest first. Pass `next_cursor`
   * back as `cursor` verbatim — an unrecognized cursor answers 400 rather than restarting.
   * `limit` caps rows READ, not returned. Prefer `list()` unless paging deliberately.
   */
  async listPage(options?: {
    cursor?: string;
    limit?: number;
    /** Exact match on your own identifier, not a prefix or a search. */
    externalId?: string;
  }): Promise<VirtualKeyPage> {
    const params = new URLSearchParams();
    if (options?.externalId) params.set("external_id", options.externalId);
    if (options?.cursor) params.set("cursor", options.cursor);
    if (options?.limit !== undefined) params.set("limit", String(options.limit));
    const query = params.toString() !== "" ? `?${params.toString()}` : "";
    const { data, next_cursor } = await this.request<{
      data: VirtualKey[];
      next_cursor?: string | null;
    }>("list virtual keys", `/api/gateway/v1/virtual-keys${query}`);
    return { data, next_cursor: next_cursor ?? null };
  }

  /**
   * Every virtual key visible to the caller (project, team, or org scoped). Follows
   * `next_cursor` until null — a short page does NOT mean done, since the visibility filter
   * runs after each page. `limit` sizes each request, it does not cap the total.
   */
  async list(options?: {
    cursor?: string;
    limit?: number;
    /** Exact match on your own identifier, not a prefix or a search. */
    externalId?: string;
  }): Promise<VirtualKey[]> {
    const pages = await collectCursorPages<VirtualKeyPage>({
      startCursor: options?.cursor,
      nextCursorOf: (page) => page.next_cursor,
      onEndlessWalk: (reason) =>
        new VirtualKeysApiError(`Failed to list virtual keys: ${reason}.`, "list virtual keys"),
      fetchPage: (cursor) =>
        this.listPage({
          cursor,
          limit: options?.limit ?? CURSOR_WALK_PAGE_SIZE,
          externalId: options?.externalId,
        }),
    });
    return pages.flatMap((page) => page.data);
  }

  /**
   * Every visible virtual key, one row at a time, fetching each page only when the
   * consumer reaches it — stop early and the rest is never read, unlike `list()` which
   * materialises the whole listing first. Raises rather than looping forever, like `list()`.
   */
  async *iterate(options?: {
    cursor?: string;
    limit?: number;
    /** Exact match on your own identifier, not a prefix or a search. */
    externalId?: string;
  }): AsyncGenerator<VirtualKey> {
    const pages = walkCursorPages<VirtualKeyPage>({
      startCursor: options?.cursor,
      nextCursorOf: (page) => page.next_cursor,
      onEndlessWalk: (reason) =>
        new VirtualKeysApiError(`Failed to list virtual keys: ${reason}.`, "list virtual keys"),
      fetchPage: (cursor) =>
        this.listPage({
          cursor,
          limit: options?.limit ?? CURSOR_WALK_PAGE_SIZE,
          externalId: options?.externalId,
        }),
    });
    for await (const page of pages) {
      yield* page.data;
    }
  }

  async get(id: string): Promise<VirtualKey> {
    const { virtual_key } = await this.request<{ virtual_key: VirtualKey }>(
      `get virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}`,
    );
    return virtual_key;
  }

  /**
   * Mint a key. The response carries the secret ONCE; nothing ever serves it again, so a create
   * that times out is recovered with `idempotencyKey` rather than by listing. With `reveal_once`
   * the response carries a reveal id in place of the secret.
   */
  async create(
    input: CreateVirtualKeyInput & { reveal_once: true },
    options?: IdempotentCreateOptions,
  ): Promise<VirtualKeyWithReveal>;
  async create(
    input: CreateVirtualKeyInput,
    options?: IdempotentCreateOptions,
  ): Promise<VirtualKeyWithSecret>;
  async create(
    input: CreateVirtualKeyInput,
    options?: IdempotentCreateOptions,
  ): Promise<VirtualKeyWithSecret | VirtualKeyWithReveal> {
    const init = idempotentCreateInit(options);
    const headers = new Headers(init.headers);
    // A key with no scope defaults to its caller's project, so that project is named.
    if (input.scopes === undefined && this.defaultProjectId) {
      headers.set("X-Project-Id", this.defaultProjectId);
    }
    return this.request<VirtualKeyWithSecret | VirtualKeyWithReveal>(
      "create virtual key",
      "/api/gateway/v1/virtual-keys",
      { method: "POST", body: JSON.stringify(input), ...init, headers },
    );
  }

  async update(
    id: string,
    input: UpdateVirtualKeyInput,
    options?: MutationOptions,
  ): Promise<VirtualKey> {
    const { virtual_key } = await this.request<{ virtual_key: VirtualKey }>(
      `update virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(input), ...mutationInit(options) },
    );
    return virtual_key;
  }

  async rotate(id: string, options?: MutationOptions): Promise<VirtualKeyWithSecret> {
    return this.request<VirtualKeyWithSecret>(
      `rotate virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}/rotate`,
      { method: "POST", ...mutationInit(options) },
    );
  }

  async revoke(id: string, options?: MutationOptions): Promise<VirtualKey> {
    const { virtual_key } = await this.request<{ virtual_key: VirtualKey }>(
      `revoke virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}/revoke`,
      { method: "POST", ...mutationInit(options) },
    );
    return virtual_key;
  }

  /** Reversible stop; enable() restores the key exactly as it was. */
  async disable(
    id: string,
    options: { reason?: string } & MutationOptions = {},
  ): Promise<VirtualKey> {
    const { virtual_key } = await this.request<{ virtual_key: VirtualKey }>(
      `disable virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}/disable`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options.reason ? { reason: options.reason } : {}),
        ...mutationInit(options),
      },
    );
    return virtual_key;
  }

  async enable(id: string, options?: MutationOptions): Promise<VirtualKey> {
    const { virtual_key } = await this.request<{ virtual_key: VirtualKey }>(
      `enable virtual key "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}/enable`,
      { method: "POST", ...mutationInit(options) },
    );
    return virtual_key;
  }

  /**
   * Aggregate spend for one key over a window in epoch milliseconds. Defaults to the
   * current UTC calendar month server-side. Reads the same cost path the dashboard reads,
   * so this number and the UI agree by construction.
   */
  async spend(
    id: string,
    options?: { from?: number; to?: number },
  ): Promise<VirtualKeySpendSummary> {
    const params = new URLSearchParams();
    if (options?.from !== undefined) params.set("from", String(options.from));
    if (options?.to !== undefined) params.set("to", String(options.to));
    const query = params.size > 0 ? `?${params.toString()}` : "";
    return this.request<VirtualKeySpendSummary>(
      `read virtual key spend "${id}"`,
      `/api/gateway/v1/virtual-keys/${encodeURIComponent(id)}/spend${query}`,
    );
  }
}
