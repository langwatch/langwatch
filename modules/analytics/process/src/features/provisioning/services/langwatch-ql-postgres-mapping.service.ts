/**
 * @see ./provisioning.ts — the ClickHouse access model applied over these tables
 * @see ./sql-text.ts — the escaping and identifier rules these statements obey
 * @see specs/lwql/api.feature
 */

import { scryptSync } from "node:crypto";

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";

import {
  clickHouseLiteral,
  postgresLiteral,
} from "../../../rules/langwatch-ql-sql-literal.rules.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import type { PostgresApprovedViewJoin } from "../../lwql-catalogue/rules/lwql-tenant-paths.rules.ts";
import {
  LWQL_SCOPED_READER_GROUP,
  lwqlOrgRoleName,
  lwqlPlacementRoleName,
} from "../rules/lwql-scoped-view.rules.ts";

const accessModel = LangWatchQLAccessModelService.create();

const sqlText = LangWatchQLSqlTextService.create();

/** Connection details of the named collection ClickHouse dials PostgreSQL with. */
export interface PostgresNamedCollection {
  /** Collection name, referenced by the PostgreSQL-engine tables. */
  collection: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

/** A column of a PostgreSQL-engine table, in ClickHouse types. */
interface LangWatchQLColumn {
  name: string;
  type: string;
}

/**
 * Connections one mapped table may hold open: two per statement the identity may run at once. A
 * statement naming a table twice holds two connections for its whole run, so at the cap none waits
 * on another (analytics ADR-008).
 */
export const DEFAULT_POSTGRES_ENGINE_POOL_SIZE =
  DEFAULT_LWQL_RESOURCE_LIMITS.maxConcurrentQueriesForUser * 2;

/** Starts the engine-table comment that names the collection values the table was built on. */
const CREDENTIAL_COMMENT_PREFIX = "lwql-credentials=";

/** Fixed, so the fingerprint is stable across processes; scrypt makes a guess costly. */
const CREDENTIAL_FINGERPRINT_SALT = "lwql-postgres-named-collection";

/**
 * Alias the approved view's body gives the base relation. Fixed rather than
 * derived, so the tenant-path hops and the column projection agree on how to
 * name it without threading a value through. A hop may not reuse it.
 */
export const POSTGRES_BASE_ALIAS = "m";

/** A view column: a source column read on an alias, or an expression written in the view. */
export type PostgresApprovedViewColumn = { exposed: string } & (
  | { source: string; alias?: string }
  | { expression: string }
);

/** The `DO` block's dollar-quote tag. */
const APPROVED_VIEW_DOLLAR_TAG = "$lwql$";

/** Quoted identifiers may hold `$`, so the grants block takes a tag no catalog name carries. */
const READER_GRANTS_DOLLAR_TAG = "$lwql_grants$";

/** Refuses a view body already carrying the outer `DO` block's own tag. */
function assertNoDollarTagCollision({ view, body }: { view: string; body: string }): void {
  if (body.includes(APPROVED_VIEW_DOLLAR_TAG)) {
    throw new Error(
      `lwql provisioning: approved view "${view}" body contains the reserved ` +
        `dollar-quote tag ${APPROVED_VIEW_DOLLAR_TAG}`,
    );
  }
}

/** Where the per-reader row scope reads each row's owning project. */
interface PostgresReaderRowScope {
  /** Alias and column carrying the row's project id. */
  tenant: { alias: string; column: string };
}

/**
 * The predicate ANDed into every scoped copy: a login sees the projects of the organizations whose
 * role it holds, or whose placement's role it holds, and no login is exempt. Inner aliases are
 * prefixed so they cannot shadow the view body's own.
 */
function readerRowScopePredicate({
  scope,
  quotedSchema,
}: {
  scope: PostgresReaderRowScope;
  quotedSchema: string;
}): string {
  const tenant = `${sqlText.postgresQuoted(scope.tenant.alias)}.${sqlText.postgresQuoted(scope.tenant.column)}`;
  const orgRole = lwqlOrgRoleName({ organizationIdExpression: "lwql_o.id" });
  const placementRole = lwqlPlacementRoleName({
    labelExpression: 'lwql_o."privateClickHouseLabel"',
  });

  return (
    `EXISTS (SELECT 1 ` +
    `FROM ${quotedSchema}."Project" lwql_p ` +
    `JOIN ${quotedSchema}."Team" lwql_t ON lwql_t.id = lwql_p."teamId" ` +
    `JOIN ${quotedSchema}."Organization" lwql_o ON lwql_o.id = lwql_t."organizationId" ` +
    `JOIN pg_roles lwql_g ON lwql_g.rolname IN (${orgRole}, ${placementRole}) ` +
    `JOIN pg_auth_members lwql_m ON lwql_m.roleid = lwql_g.oid ` +
    `JOIN pg_roles lwql_u ON lwql_u.oid = lwql_m.member AND lwql_u.rolname = current_user ` +
    `WHERE lwql_p.id = ${tenant})`
  );
}

/**
 * The fallback branch's guarded re-grants, run only when the `DROP`+`CREATE` path
 * actually drops the view. Empty when there is no role to re-grant.
 */
function readerRegrantClause({
  roles,
  qualifiedView,
}: {
  roles: readonly string[];
  qualifiedView: string;
}): string {
  return roles
    .map(
      (role) =>
        `\n    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${postgresLiteral(role)}) THEN\n` +
        `      GRANT SELECT ON ${qualifiedView} TO ${sqlText.postgresQuoted(role)};\n` +
        `    END IF;`,
    )
    .join("");
}

/** A defined-but-blank `rowFilter` is refused rather than read as no filter. */
function assertRowFilterNotBlank({
  view,
  rowFilter,
}: {
  view: string;
  rowFilter: string | undefined;
}): void {
  if (rowFilter !== undefined && rowFilter.trim().length === 0) {
    throw new Error(`lwql provisioning: approved view "${view}" has a blank rowFilter`);
  }
}

/**
 * The base alias is fixed, so a hop reusing it would make `"m".<from>` ambiguous
 * between the base relation and that hop; two hops sharing an alias are the same
 * ambiguity between themselves.
 */
function assertJoinAliasesDistinct({
  view,
  joins,
}: {
  view: string;
  joins: readonly PostgresApprovedViewJoin[];
}): void {
  const seen = new Set<string>([POSTGRES_BASE_ALIAS]);
  for (const hop of joins) {
    if (hop.relation.length === 0) {
      throw new Error(
        `lwql provisioning: approved view "${view}" has a tenant-path hop with an empty relation`,
      );
    }

    if (seen.has(hop.alias)) {
      throw new Error(
        hop.alias === POSTGRES_BASE_ALIAS
          ? `lwql provisioning: approved view "${view}" tenant-path hop reuses the base alias "${POSTGRES_BASE_ALIAS}"`
          : `lwql provisioning: approved view "${view}" tenant-path reuses alias "${hop.alias}"`,
      );
    }

    seen.add(hop.alias);
  }
}

/** How the dedicated PostgreSQL role is constrained. */
export interface PostgresReaderRole {
  role: string;
  password: string;
  /** Schema the approved views live in. */
  schema: string;
  /** Views — never base tables — the role may read. */
  approvedViews: string[];
  connectionLimit: number;
  /** PostgreSQL interval literal, e.g. `10s`. */
  statementTimeout: string;
}

/**
 * Matches the ClickHouse-side ceilings, so neither layer outlives the other. `connectionLimit`
 * is a *floor for a one-table deployment* and is not the number a real catalog should use: the
 * demand is per mapped table, so the cap has to be derived from how many there are.
 */
export const DEFAULT_POSTGRES_READER_LIMITS = {
  connectionLimit: 5,
  statementTimeout: "10s",
} as const;

/** The PostgreSQL-resident datasets, as the statements that map them into ClickHouse. */
export class LangWatchQLPostgresMappingService {
  static create(): LangWatchQLPostgresMappingService {
    return new LangWatchQLPostgresMappingService();
  }

  private constructor() {}

  /**
   * A short, one-way digest of every value the named collection holds plus the schema the
   * engine tables read, never the password itself. An engine table's pool keeps the values it
   * was built with, so a changed digest means rebuild.
   */
  credentialFingerprint({
    connection,
    schema,
    connectionPoolSize = DEFAULT_POSTGRES_ENGINE_POOL_SIZE,
  }: {
    connection: Omit<PostgresNamedCollection, "collection">;
    /** The pool the tables are built with: a table on another size reads as stale. */
    connectionPoolSize?: number;
    /** Part of the digest, with the pool size: a table built before either was pinned is stale. */
    schema: string;
  }): string {
    const { host, port, database, user, password } = connection;
    const material = JSON.stringify([
      host,
      port,
      database,
      user,
      password,
      schema,
      connectionPoolSize,
    ]);

    return scryptSync(material, CREDENTIAL_FINGERPRINT_SALT, 8).toString("hex");
  }

  /** The comment an engine table built on these collection values carries. */
  credentialComment({ fingerprint }: { fingerprint: string }): string {
    return `${CREDENTIAL_COMMENT_PREFIX}${fingerprint}`;
  }

  /**
   * Maps one approved PostgreSQL view into the LangWatchQL database as a PostgreSQL-engine
   * table. `OR REPLACE` swaps atomically on an Atomic or Replicated database, so a run that fails
   * (a missing named collection) leaves the working table in place (issue #8726).
   */
  engineTableStatement({
    names,
    table,
    columns,
    collection,
    postgresRelation,
    schema,
    connectionPoolSize = DEFAULT_POSTGRES_ENGINE_POOL_SIZE,
    credentialFingerprint,
  }: {
    names: LangWatchQLNames;
    table: string;
    columns: LangWatchQLColumn[];
    collection: string;
    postgresRelation: string;
    /** The app PostgreSQL schema; the role's search_path is never set, so it may omit it. */
    schema: string;
    /** Connections this one mapped table may hold open. See the constant. */
    connectionPoolSize?: number;
    /** Stamped once ClickHouse is shown to hold these values; absent reads as stale (#8858). */
    credentialFingerprint?: string;
  }): string {
    accessModel.assertNames(names);
    sqlText.assertIdentifier(collection, "named collection");
    sqlText.assertIdentifier(postgresRelation, "postgresRelation");
    if (columns.length === 0) {
      throw new Error(
        `lwql provisioning: PostgreSQL-engine table "${table}" needs at least one column`,
      );
    }

    if (!Number.isInteger(connectionPoolSize) || connectionPoolSize < 1) {
      throw new Error(
        `lwql provisioning: connectionPoolSize must be a positive integer, got ${connectionPoolSize}`,
      );
    }

    const columnList = columns
      .map((column) => `${sqlText.assertIdentifier(column.name, "column")} ${column.type}`)
      .join(", ");
    const comment =
      credentialFingerprint === undefined
        ? ""
        : ` COMMENT ${clickHouseLiteral(this.credentialComment({ fingerprint: credentialFingerprint }))}`;

    return (
      `CREATE OR REPLACE TABLE ${accessModel.qualified(names, table)} (${columnList}) ` +
      `ENGINE = PostgreSQL(${collection}, table=${clickHouseLiteral(postgresRelation)}, schema=${clickHouseLiteral(schema)}) ` +
      `SETTINGS postgresql_connection_pool_size = ${connectionPoolSize}, ` +
      `postgresql_connection_pool_auto_close_connection = 1` +
      comment
    );
  }

  /**
   * The approved PostgreSQL view for one mapped dataset. The boundary the whole PostgreSQL half
   * rests on.
   */
  approvedViewStatement({
    schema,
    view,
    baseRelation,
    columns,
    joins = [],
    rowFilter,
    readerRole,
    rowScope,
    viewSchema = schema,
    onlyWhen,
  }: {
    /** The app schema: the base relation, the tenant-path hops and the row scope read it. */
    schema: string;
    /** Name of the view to create. */
    view: string;
    /** Table in the application's schema it reads, aliased {@link POSTGRES_BASE_ALIAS}. */
    baseRelation: string;
    /**
     * Exposed name, the column behind it, and the alias it is read on, in catalog order.
     * `alias` defaults to {@link POSTGRES_BASE_ALIAS}; the tenant column names the last
     * {@link joins} hop's alias. An `expression` replaces the `source` read: catalogue text.
     */
    columns: readonly PostgresApprovedViewColumn[];
    /**
     * The join chain from the base relation to the relation carrying the owning
     * project. Empty renders a single-table body.
     */
    joins?: readonly PostgresApprovedViewJoin[];
    /**
     * A visibility rule ANDed into the view's WHERE clause. A defined-but-blank
     * filter is refused rather than silently read as "no restriction". May
     * contain `{{schema}}`, replaced with this call's quoted schema.
     */
    rowFilter?: string;
    /**
     * The reader role to re-grant `SELECT` to if this run takes the fallback
     * `DROP`+`CREATE` path — the only path that can lose the grant, since
     * `CREATE OR REPLACE VIEW` never touches privileges.
     */
    readerRole?: string;
    /**
     * Per-reader row scoping. When set the view is `security_barrier` and its WHERE clause
     * carries the scope predicate; the scoped-reader group is re-granted on the fallback path.
     */
    rowScope?: PostgresReaderRowScope;
    /** The schema the view is created in; defaults to {@link schema}. */
    viewSchema?: string;
    /** SQL condition the whole statement runs under; absent, it always runs. */
    onlyWhen?: string;
  }): string {
    const quotedSchema = sqlText.postgresQuoted(schema);
    const quotedView = sqlText.postgresQuoted(view);
    const qualifiedView = `${sqlText.postgresQuoted(viewSchema)}.${quotedView}`;
    if (columns.length === 0) {
      throw new Error(`lwql provisioning: approved view "${view}" needs at least one column`);
    }

    assertRowFilterNotBlank({ view, rowFilter });
    assertJoinAliasesDistinct({ view, joins });
    const projection = columns
      .map(
        (column) =>
          `  ${
            "expression" in column
              ? column.expression
              : `${sqlText.postgresQuoted(column.alias ?? POSTGRES_BASE_ALIAS)}.` +
                sqlText.postgresQuoted(column.source)
          } AS ${sqlText.postgresQuoted(column.exposed)}`,
      )
      .join(",\n");
    let previousAlias = POSTGRES_BASE_ALIAS;
    const joinClause = joins
      .map((hop) => {
        const clause =
          `\nJOIN ${quotedSchema}.${sqlText.postgresQuoted(hop.relation)} AS ${sqlText.postgresQuoted(hop.alias)} ` +
          `ON ${sqlText.postgresQuoted(previousAlias)}.${sqlText.postgresQuoted(hop.on.from)} = ` +
          `${sqlText.postgresQuoted(hop.alias)}.${sqlText.postgresQuoted(hop.on.to)}`;
        previousAlias = hop.alias;

        return clause;
      })
      .join("");
    // The catalog author writes `rowFilter` once, before any deployment's schema
    // is known, so a filter naming a sibling relation cannot spell that schema
    // literally; `{{schema}}` defers it to this call's actual schema.
    const resolvedRowFilter = rowFilter?.replaceAll("{{schema}}", quotedSchema);
    const conditions = [
      ...(resolvedRowFilter ? [`(${resolvedRowFilter})`] : []),
      ...(rowScope ? [readerRowScopePredicate({ scope: rowScope, quotedSchema })] : []),
    ];
    const whereClause = conditions.length > 0 ? `\nWHERE ${conditions.join("\nAND ")}` : "";
    const viewOptions = rowScope ? " WITH (security_barrier=true)" : "";
    const body =
      `SELECT\n${projection}\n` +
      `FROM ${quotedSchema}.${sqlText.postgresQuoted(baseRelation)} AS ${sqlText.postgresQuoted(POSTGRES_BASE_ALIAS)}` +
      joinClause +
      whereClause;
    assertNoDollarTagCollision({ view, body });
    // `CREATE OR REPLACE VIEW` refuses a changed column list; the fallback drops
    // and recreates, which is the only path that loses the reader's grant, so
    // that branch — and only that branch — re-grants it.
    const regrant = readerRegrantClause({
      roles: [...(readerRole ? [readerRole] : []), ...(rowScope ? [LWQL_SCOPED_READER_GROUP] : [])],
      qualifiedView,
    });

    const block =
      `BEGIN\n` +
      `  CREATE OR REPLACE VIEW ${qualifiedView}${viewOptions} AS\n${body};\n` +
      `EXCEPTION\n` +
      `  WHEN feature_not_supported OR invalid_table_definition THEN\n` +
      `    DROP VIEW IF EXISTS ${qualifiedView};\n` +
      `    CREATE VIEW ${qualifiedView}${viewOptions} AS\n${body};${regrant}\n` +
      `END`;
    if (onlyWhen === undefined) {
      return `DO ${APPROVED_VIEW_DOLLAR_TAG}\n${block}\n${APPROVED_VIEW_DOLLAR_TAG}`;
    }

    return (
      `DO ${APPROVED_VIEW_DOLLAR_TAG}\n` +
      `BEGIN\n` +
      `  IF ${onlyWhen} THEN\n${block};\n  END IF;\n` +
      `END\n${APPROVED_VIEW_DOLLAR_TAG}`
    );
  }

  /**
   * Provisions the dedicated PostgreSQL role the named collection connects as.
   */
  readerRoleStatements({ reader }: { reader: PostgresReaderRole }): string[] {
    // Quoted, like every other PostgreSQL identifier this module emits — and the
    // existence probe compares `rolname` against the *unquoted* spelling on
    // purpose: `CREATE ROLE "ChReader"` stores `ChReader`, so an unquoted create
    // would store `chreader`, never match the probe, and make every re-run try to
    // create a role that already exists.
    const role = sqlText.postgresQuoted(reader.role);
    const schema = sqlText.postgresQuoted(reader.schema);
    if (reader.approvedViews.length === 0) {
      throw new Error(
        `lwql provisioning: PostgreSQL role "${reader.role}" needs at least one approved view; ` +
          `a role with no readable relation cannot serve the mapped tables`,
      );
    }

    // Both revokes are needed, and they are not interchangeable. `ON SCHEMA` covers only
    // CREATE and USAGE on the schema itself; the relation-level privileges live on the tables
    // and views and survive it.
    const grants = [
      `REVOKE ALL ON SCHEMA ${schema} FROM ${role}`,
      `REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`,
      `GRANT USAGE ON SCHEMA ${schema} TO ${role}`,
      ...reader.approvedViews.map(
        (view) => `GRANT SELECT ON ${schema}.${sqlText.postgresQuoted(view)} TO ${role}`,
      ),
    ];
    // Positive, not merely an integer: PostgreSQL reads `CONNECTION LIMIT -1`
    // as unlimited, which silently inverts the budget this limit exists to hold.
    if (!Number.isInteger(reader.connectionLimit) || reader.connectionLimit < 1) {
      throw new Error(
        `lwql provisioning: connectionLimit must be a positive integer, got ${reader.connectionLimit}`,
      );
    }

    return [
      `DO $$\nBEGIN\n` +
        `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${postgresLiteral(reader.role)}) THEN\n` +
        `    EXECUTE 'CREATE ROLE ${role} LOGIN';\n` +
        `  END IF;\nEND\n$$`,
      `ALTER ROLE ${role} WITH LOGIN PASSWORD ${postgresLiteral(reader.password)} ` +
        `CONNECTION LIMIT ${reader.connectionLimit}`,
      `ALTER ROLE ${role} SET default_transaction_read_only = on`,
      `ALTER ROLE ${role} SET statement_timeout = ${postgresLiteral(reader.statementTimeout)}`,
      // One statement is one transaction: a live read never sees the revoked, ungranted gap.
      `DO ${READER_GRANTS_DOLLAR_TAG}\nBEGIN\n` +
        grants.map((grant) => `  ${grant};\n`).join("") +
        `END\n${READER_GRANTS_DOLLAR_TAG}`,
    ];
  }
}
