import type {
  ConfigStoreLwqlEntity,
  LwqlAccessModelIdentity,
  LwqlAccessModelOwner,
} from "../rules/langwatch-ql-config-store.rules.ts";

/** The collections a server holds and each PostgreSQL engine table's binding. */
export interface LwqlCollectionState {
  readonly available: readonly string[];
  readonly bound: Readonly<Record<string, string>>;
  /** The `available` ones a config file defines (`source = 'CONFIG'`): no statement writes them. */
  readonly configDefined?: readonly string[];
}

/** One key-map row: a project's key hash and the project it resolves to. */
export interface LwqlKeyMapInsertRow {
  readonly KeyHash: string;
  readonly TenantId: string;
}

export interface SkippedProvisioningStatement {
  /** 1-based position in the batch. */
  readonly index: number;
  readonly code: number;
  readonly kind: string;
}

export interface RunClickHouseStatementsResult {
  readonly skipped: SkippedProvisioningStatement[];
}

/** How loudly a failed statement is logged: `warn` where a later check retries it. */
export type ProvisioningFailureLevel = "error" | "warn";

/** The named tables, views and SQL functions the server holds now. */
export interface LwqlClickHouseInventory {
  /** Each named table or view present. */
  readonly relations: readonly string[];
  /** Each present relation's comment, by name; empty where it has none. */
  readonly comments: Readonly<Record<string, string>>;
  /** Each present relation's column names, by name. */
  readonly columns: Readonly<Record<string, readonly string[]>>;
  /** The named SQL user-defined functions present. */
  readonly functions: readonly string[];
}

/** The PostgreSQL connection values a probe dials with, outside any named collection. */
export interface LwqlPostgresCredentials {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

/** A PostgreSQL login by the collection that holds it, or by its values. */
export type LwqlPostgresLoginSource =
  | { readonly collection: string }
  | { readonly credentials: LwqlPostgresCredentials };

/** What a login reads: on how many replicas, and on how many of them as a member of the role. */
export type LwqlPostgresLoginReading =
  | { readonly kind: "read"; readonly replicas: number; readonly members: number }
  /** PostgreSQL's connection limit for the login refused it: for a moment, as others use it. */
  | { readonly kind: "busy"; readonly cause: unknown };

/**
 * Untenanted statements on the shared server, restated from the stores' `clickhouseAdmin`
 * member so this module depends on no framework package (ADR-159).
 */
export interface ClickHouseAdminStatements {
  command(statement: string): Promise<void>;
  rows(sql: string, params?: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>[]>;
  insert(input: {
    table: string;
    rows: readonly Readonly<Record<string, unknown>>[];
    settings?: Readonly<Record<string, string | number>>;
  }): Promise<void>;
}

/** One row policy: the table it guards and who it applies to. */
export interface LwqlRowPolicy {
  readonly table: string;
  readonly appliesTo: readonly string[];
  readonly appliesToAll: boolean;
  readonly hasExceptions: boolean;
}

/** The admin ClickHouse the access model is provisioned on, over one connection per run. */
export abstract class LangWatchQLProvisioningRepository {
  abstract runStatements(input: {
    statements: readonly string[];
    configStoreEntities?: readonly ConfigStoreLwqlEntity[];
    failureLevel?: ProvisioningFailureLevel;
  }): Promise<RunClickHouseStatementsResult>;
  /** Catalog reads of the relations, their columns and the functions; throws if unreachable. */
  abstract readInventory(input: {
    database: string;
    relations: readonly string[];
    functions: readonly string[];
  }): Promise<LwqlClickHouseInventory>;
  /** Which candidate collections exist and each engine table's binding; empty where unreadable. */
  abstract readCollectionState(input: {
    database: string;
    candidates: readonly string[];
  }): Promise<LwqlCollectionState>;
  /**
   * Reads through the `postgresql` table function, which dials with the collection's values as
   * loaded now (never a table's cached pool); with `cluster`, on every replica. Throws on failure.
   */
  abstract probePostgresCollection(input: {
    collection: string;
    relation: string;
    /**
     * The PostgreSQL schema holding the approved view. An unqualified name resolves through the
     * role's search_path, which provisioning never sets, so the default can exclude this schema.
     */
    schema: string;
    cluster: string | undefined;
  }): Promise<void>;
  /** The same read with explicit values; throws when they do not authenticate. */
  abstract probePostgresCredentials(input: {
    credentials: LwqlPostgresCredentials;
    relation: string;
    schema: string;
    cluster: string | undefined;
  }): Promise<void>;
  /**
   * Reads the scoped project keys through a private server's login on every replica, and whether
   * it is a direct member of `role` there. `member` is its user where known, so a replica that
   * still reads as another login does not count. Throws on any other failure.
   */
  abstract readPostgresLogin(input: {
    source: LwqlPostgresLoginSource;
    role: string;
    member: string | undefined;
    cluster: string | undefined;
  }): Promise<LwqlPostgresLoginReading>;
  abstract inventoryConfigStore(input: {
    names: LwqlAccessModelIdentity;
  }): Promise<ConfigStoreLwqlEntity[]>;
  abstract probeOwner(input: { names: LwqlAccessModelIdentity }): Promise<LwqlAccessModelOwner>;
  abstract queryRows(sql: string): Promise<Record<string, unknown>[]>;
  /** The threads a profile may name here: `wanted`, or the server's own cap where it is lower. */
  abstract getThreadCap(input: { wanted: number }): Promise<number>;
  /** Whether the settings profile already names the FINAL partition-pruning setting. */
  abstract holdsFinalPruning(input: { profile: string }): Promise<boolean>;
  /**
   * Whether FINAL reads open every partition here and the setting may be changed. On a cluster of
   * `hosts`, only once every server knows the setting: an older one cannot load such a profile.
   */
  abstract opensEveryPartition(input: {
    cluster: string | undefined;
    hosts: number;
  }): Promise<boolean>;
  /** Adds the setting that keeps FINAL reads inside their time bound; the rest stays as it is. */
  abstract addFinalPruning(input: { profile: string }): Promise<void>;
  /** Every row policy on `tables` (`database.table`), as the server holds it. */
  abstract findRowPolicies(input: { tables: readonly string[] }): Promise<LwqlRowPolicy[]>;
  /** Whether `user` may select every one of `columns` of `database.table`; throws if unread. */
  abstract holdsSelectGrant(input: {
    user: string;
    database: string;
    table: string;
    columns: readonly string[];
  }): Promise<boolean>;
  /**
   * Whether `table` (qualified and validated) holds its owner's tenantless filled mark, the row
   * whose `column` (validated) is `value`; throws when unread, a missing table included.
   */
  abstract holdsFillMark(input: { table: string; column: string; value: string }): Promise<boolean>;
  /** Which of `views` in `database` exist with a definition that names `relation`. */
  abstract findViewsNaming(input: {
    database: string;
    views: readonly string[];
    relation: string;
  }): Promise<string[]>;
  abstract findKeyMapHashes(input: { table: string; tenantId: string }): Promise<string[]>;
  abstract insertKeyMapRows(input: {
    table: string;
    rows: readonly LwqlKeyMapInsertRow[];
  }): Promise<void>;
  abstract close(): Promise<void>;
}
