/**
 * The only LangWatchQL database seam. An executor runs an already-validated statement as the
 * restricted identity — never the application's administrative client, which has no tenant row
 * policy.
 */
import type { LangWatchQLColumn, LangWatchQLStatistics } from "@langwatch/analytics-contract";
import type { TenantRoute } from "@langwatch/clickhouse-client";

/** A submitted, already-validated query as it reaches the transport. */
export interface LangWatchQLExecutionRequest {
  /** The caller's statement, save for the default `LIMIT` appended when it names none. */
  readonly sql: string;
  /** Values for the parameters the SQL declares. */
  readonly parameters?: Readonly<Record<string, unknown>>;
  /** The caller's tenant capability, sent as the one changeable setting. */
  readonly tenantCapability: string;
  /** The projects the capability scopes the run to, named in the query log's comment. */
  readonly projectIds: readonly string[];
  /** Present only where the server holds key rows: the projects its check must find covered. */
  readonly keyMapGuard?: {
    readonly projectIds: readonly string[];
    /** The rows are the server's own copy of PostgreSQL's, not pushed ones. */
    readonly isLocalCopy?: boolean;
  };
}

/**
 * Which hashes a run's capability carries: `sha256(lwqlKey)`, or the hash bound to the
 * organisation whose own server holds a pushed key map (ADR-200, plan §2.4).
 */
export type LangWatchQLCapabilityDomain =
  | { readonly kind: "plain" }
  | { readonly kind: "organisation"; readonly organizationId: string };

/** The shared server's, and a postgres-mode private server's, capability domain. */
export const PLAIN_CAPABILITY_DOMAIN: LangWatchQLCapabilityDomain = { kind: "plain" };

/** The two bounds the service applies to a result; neither is enforced by the executor. */
export interface LangWatchQLResultLimits {
  /** The row cap — the `LIMIT` appended to a statement naming none. */
  readonly maxRows: number;
  /** The hard JSON byte ceiling; a result past it is refused, never cut. */
  readonly maxResultBytes: number;
}

/** A finished execution: every row the database returned. The service bounds them. */
export interface LangWatchQLExecutionResult {
  readonly columns: readonly LangWatchQLColumn[];
  readonly rows: readonly Record<string, unknown>[];
  readonly statistics: LangWatchQLStatistics;
}

/** How to reach the LangWatchQL schema as the restricted identity. */
export interface LangWatchQLConnection {
  /** ClickHouse HTTP endpoint. */
  readonly url: string;
  /** The restricted identity — never an administrative account. */
  readonly username: string;
  readonly password: string;
  /** Database an unqualified table name resolves to, i.e. the LangWatchQL one. */
  readonly database: string;
  /** Custom setting carrying the tenant capability, per the settings profile. */
  readonly tenantSetting: string;
}

/** Where a statement over these projects runs; refuses rather than fall back to shared. */
export type LangWatchQLTenantRouting = (input: {
  tenantIds: readonly string[];
}) => Promise<TenantRoute>;

/** The server a run goes to, and its database where that is not the shared one. */
export interface LangWatchQLRoute {
  readonly executor: LangWatchQLExecutorRepository;
  readonly database?: string;
  /** The placement's capability domain; absent is plain. */
  readonly capabilityDomain?: LangWatchQLCapabilityDomain;
}

/** The narrow seam the LangWatchQL service depends on: where a run goes, then what runs it. */
export interface LangWatchQLRouter {
  resolveRoute(input: { tenantIds: readonly string[] }): Promise<LangWatchQLRoute>;
  close(): Promise<void>;
}

/** Every ClickHouse an executor can dial: the shared one, or one organization's own. */
export const LWQL_TARGETS = ["shared", "private"] as const;
/** Which ClickHouse an executor dials. */
export type LangWatchQLTarget = (typeof LWQL_TARGETS)[number];

/** Runs a statement on one server; a single-server deployment routes every run to it. */
export abstract class LangWatchQLExecutorRepository implements LangWatchQLRouter {
  /** The ClickHouse this executor's runs reach; a single-server deployment's is the shared one. */
  readonly target: LangWatchQLTarget = "shared";

  abstract execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult>;

  /**
   * Where a run over these projects goes. A single-server executor is its own answer, on the
   * deployment's database.
   */
  resolveRoute(_input: { tenantIds: readonly string[] }): Promise<LangWatchQLRoute> {
    return Promise.resolve({ executor: this });
  }

  /**
   * Releases whatever transport this executor holds.
   */
  close(): Promise<void> {
    return Promise.resolve();
  }
}
