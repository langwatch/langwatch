/**
 * The PostgreSQL reader role and approved views, as SQL text: `CONNECTION LIMIT -1` provisions
 * cleanly and reads as unlimited; a malformed tenant path is ambiguous SQL. Both are refused.
 * @see ../langwatch-ql-postgres-mapping.service.ts
 * @see specs/lwql/api.feature
 */

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { describe, expect, it } from "vitest";

import {
  organizationTenantPath,
  parentTenantPath,
  projectTenantPath,
  teamTenantPath,
} from "../../../lwql-catalogue/rules/lwql-tenant-paths.rules.ts";
import {
  DEFAULT_POSTGRES_ENGINE_POOL_SIZE,
  DEFAULT_POSTGRES_READER_LIMITS,
  LangWatchQLPostgresMappingService,
  type PostgresReaderRole,
} from "../langwatch-ql-postgres-mapping.service.ts";

const postgresMapping = LangWatchQLPostgresMappingService.create();

/** A role that is valid in every respect, so a case varies exactly one thing. */
function readerRole(overrides: Partial<PostgresReaderRole> = {}): PostgresReaderRole {
  return {
    role: "ChReader",
    password: "not-a-real-password",
    schema: "public",
    approvedViews: ["lwql_traces"],
    connectionLimit: DEFAULT_POSTGRES_READER_LIMITS.connectionLimit,
    statementTimeout: DEFAULT_POSTGRES_READER_LIMITS.statementTimeout,
    ...overrides,
  };
}

describe("given the PostgreSQL reader role statements", () => {
  describe("when the connection limit is a positive integer", () => {
    it("carries the limit into the ALTER ROLE statement", () => {
      const statements = postgresMapping.readerRoleStatements({
        reader: readerRole({ connectionLimit: 7 }),
      });

      expect(statements.some((statement) => statement.includes("CONNECTION LIMIT 7"))).toBe(true);
    });
  });

  describe("when a relation is no longer approved", () => {
    it("revokes relation privileges, not only schema privileges", () => {
      const statements = postgresMapping.readerRoleStatements({
        reader: readerRole({ approvedViews: ["lwql_traces"] }),
      });

      expect(
        statements.some((statement) =>
          statement.includes(
            `REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "public" FROM "ChReader";`,
          ),
        ),
        "schema-level revoke does not reach relation grants",
      ).toBe(true);
    });

    /** @scenario "The PostgreSQL reader's grants change in one transaction" */
    it("revokes and grants in one statement, revoking first, so no read sees a gap", () => {
      const statements = postgresMapping.readerRoleStatements({
        reader: readerRole({ approvedViews: ["lwql_traces", "lwql_topics"] }),
      });
      const touching = statements.filter((statement) => /\b(REVOKE|GRANT)\b/.test(statement));

      expect(touching).toHaveLength(1);
      const [grants = ""] = touching;
      expect(grants).toMatch(/^DO \$lwql_grants\$\nBEGIN\n[\s\S]*\nEND\n\$lwql_grants\$$/);
      const revokeAt = grants.indexOf("REVOKE ALL PRIVILEGES ON ALL TABLES");
      expect(revokeAt).toBeGreaterThan(-1);
      for (const view of ["lwql_traces", "lwql_topics"]) {
        expect(grants.indexOf(`GRANT SELECT ON "public"."${view}"`)).toBeGreaterThan(revokeAt);
      }
    });
  });

  describe.each([
    { label: "unlimited (-1)", connectionLimit: -1 },
    { label: "zero", connectionLimit: 0 },
    { label: "negative", connectionLimit: -5 },
    { label: "fractional", connectionLimit: 2.5 },
    { label: "not a number", connectionLimit: Number.NaN },
  ])("when the connection limit is $label", ({ connectionLimit }) => {
    it("refuses to emit any statement", () => {
      expect(() =>
        postgresMapping.readerRoleStatements({
          reader: readerRole({ connectionLimit }),
        }),
      ).toThrow(/connectionLimit must be a positive integer/);
    });
  });

  describe("when no view is approved", () => {
    it("refuses to provision a role that could read nothing", () => {
      expect(() =>
        postgresMapping.readerRoleStatements({
          reader: readerRole({ approvedViews: [] }),
        }),
      ).toThrow(/at least one approved view/);
    });
  });

  describe("when the password contains a single quote", () => {
    it("doubles the quote so the literal stays closed", () => {
      const statements = postgresMapping.readerRoleStatements({
        reader: readerRole({ password: "pa'ss'word" }),
      });
      const alter = statements.find((statement) => statement.includes("WITH LOGIN PASSWORD"));

      expect(alter).toContain("PASSWORD 'pa''ss''word'");
      expect(alter).not.toContain("PASSWORD 'pa'ss'word'");
    });
  });

  describe("when the role may already exist", () => {
    it("guards CREATE ROLE behind a pg_roles existence probe", () => {
      const statements = postgresMapping.readerRoleStatements({
        reader: readerRole({ role: "lwql_ro" }),
      });
      const create = statements[0];

      expect(create).toContain("IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lwql_ro')");
      expect(create).toContain('CREATE ROLE "lwql_ro" LOGIN');
      expect(
        statements.some((statement) =>
          statement.includes('ALTER ROLE "lwql_ro" WITH LOGIN PASSWORD'),
        ),
      ).toBe(true);
    });
  });
});

describe("given postgresApprovedViewStatement", () => {
  const SCHEMA = "public";

  describe("when the mapping carries no tenant path", () => {
    it("reads the tenant column off the base relation, aliased m", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_topics",
        baseRelation: "Topic",
        columns: [
          { exposed: "TenantId", source: "projectId" },
          { exposed: "TopicId", source: "id" },
        ],
        joins: projectTenantPath(),
      });

      expect(statement).toContain(
        `CREATE OR REPLACE VIEW "public"."lwql_topics" AS\n` +
          `SELECT\n` +
          `  "m"."projectId" AS "TenantId",\n` +
          `  "m"."id" AS "TopicId"\n` +
          `FROM "public"."Topic" AS "m"`,
      );
      expect(statement).toContain(`DROP VIEW IF EXISTS "public"."lwql_topics"`);
      expect(statement).toContain(
        `CREATE VIEW "public"."lwql_topics" AS\n` +
          `SELECT\n` +
          `  "m"."projectId" AS "TenantId",\n` +
          `  "m"."id" AS "TopicId"\n` +
          `FROM "public"."Topic" AS "m"`,
      );
    });
  });

  describe("when the base relation is team-scoped", () => {
    it("joins the base's teamId to Project and reads TenantId off p", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_group_things",
        baseRelation: "GroupThing",
        columns: [
          { exposed: "TenantId", source: "id", alias: "p" },
          { exposed: "GroupThingId", source: "id" },
        ],
        joins: teamTenantPath(),
      });

      const expectedBody =
        `SELECT\n` +
        `  "p"."id" AS "TenantId",\n` +
        `  "m"."id" AS "GroupThingId"\n` +
        `FROM "public"."GroupThing" AS "m"\n` +
        `JOIN "public"."Project" AS "p" ON "m"."teamId" = "p"."teamId"`;
      expect(statement).toContain(
        `CREATE OR REPLACE VIEW "public"."lwql_group_things" AS\n${expectedBody}`,
      );
      expect(statement).toContain(`DROP VIEW IF EXISTS "public"."lwql_group_things"`);
      expect(statement).toContain(`CREATE VIEW "public"."lwql_group_things" AS\n${expectedBody}`);
    });
  });

  describe("when the base relation is organization-scoped", () => {
    it("chains Organization -> Team -> Project and reads TenantId off p", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_virtual_keys",
        baseRelation: "VirtualKey",
        columns: [
          { exposed: "TenantId", source: "id", alias: "p" },
          { exposed: "VirtualKeyId", source: "id" },
        ],
        joins: organizationTenantPath(),
      });

      const expectedBody =
        `SELECT\n` +
        `  "p"."id" AS "TenantId",\n` +
        `  "m"."id" AS "VirtualKeyId"\n` +
        `FROM "public"."VirtualKey" AS "m"\n` +
        `JOIN "public"."Team" AS "t" ON "m"."organizationId" = "t"."organizationId"\n` +
        `JOIN "public"."Project" AS "p" ON "t"."id" = "p"."teamId"`;
      expect(statement).toContain(
        `CREATE OR REPLACE VIEW "public"."lwql_virtual_keys" AS\n${expectedBody}`,
      );
      expect(statement).toContain(`DROP VIEW IF EXISTS "public"."lwql_virtual_keys"`);
      expect(statement).toContain(`CREATE VIEW "public"."lwql_virtual_keys" AS\n${expectedBody}`);
    });
  });

  describe("when the base relation reaches its scope through a parent", () => {
    it("hops to the parent first, then appends the parent's org chain", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_ledger_entries",
        baseRelation: "GatewayBudgetLedger",
        columns: [
          { exposed: "TenantId", source: "id", alias: "p" },
          { exposed: "LedgerEntryId", source: "id" },
        ],
        joins: parentTenantPath({
          parent: "GatewayBudget",
          foreignKey: "budgetId",
          alias: "gb",
          tail: organizationTenantPath(),
        }),
      });

      const expectedBody =
        `SELECT\n` +
        `  "p"."id" AS "TenantId",\n` +
        `  "m"."id" AS "LedgerEntryId"\n` +
        `FROM "public"."GatewayBudgetLedger" AS "m"\n` +
        `JOIN "public"."GatewayBudget" AS "gb" ON "m"."budgetId" = "gb"."id"\n` +
        `JOIN "public"."Team" AS "t" ON "gb"."organizationId" = "t"."organizationId"\n` +
        `JOIN "public"."Project" AS "p" ON "t"."id" = "p"."teamId"`;
      expect(statement).toContain(
        `CREATE OR REPLACE VIEW "public"."lwql_ledger_entries" AS\n${expectedBody}`,
      );
      expect(statement).toContain(`DROP VIEW IF EXISTS "public"."lwql_ledger_entries"`);
      expect(statement).toContain(`CREATE VIEW "public"."lwql_ledger_entries" AS\n${expectedBody}`);
    });
  });

  describe("when a rowFilter is given", () => {
    it("ANDs it into a WHERE clause after the join chain", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_topics",
        baseRelation: "Topic",
        columns: [
          { exposed: "TenantId", source: "projectId" },
          { exposed: "TopicId", source: "id" },
        ],
        joins: projectTenantPath(),
        rowFilter: `"m"."isShared" = true`,
      });

      const expectedBody =
        `SELECT\n` +
        `  "m"."projectId" AS "TenantId",\n` +
        `  "m"."id" AS "TopicId"\n` +
        `FROM "public"."Topic" AS "m"\n` +
        `WHERE ("m"."isShared" = true)`;
      expect(statement).toContain(
        `CREATE OR REPLACE VIEW "public"."lwql_topics" AS\n${expectedBody}`,
      );
      expect(statement).toContain(`CREATE VIEW "public"."lwql_topics" AS\n${expectedBody}`);
    });

    it("refuses a blank rowFilter", () => {
      expect(() =>
        postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_topics",
          baseRelation: "Topic",
          columns: [{ exposed: "TenantId", source: "projectId" }],
          rowFilter: "   ",
        }),
      ).toThrow(/blank rowFilter/);
    });
  });

  const SIMPLE_COLUMNS = [{ exposed: "TenantId", source: "projectId" }];

  describe("given the DO-block atomic upgrade path", () => {
    it("emits one statement: CREATE OR REPLACE first, DROP+CREATE only on the reorder SQLSTATEs", () => {
      const statement = postgresMapping.approvedViewStatement({
        schema: SCHEMA,
        view: "lwql_topics",
        baseRelation: "Topic",
        columns: SIMPLE_COLUMNS,
      });

      expect(statement).toContain("DO $lwql$");
      expect(statement).toContain("CREATE OR REPLACE VIEW");
      expect(statement).toContain("EXCEPTION");
      expect(statement).toContain("WHEN feature_not_supported OR invalid_table_definition THEN");
      expect(statement).toContain('DROP VIEW IF EXISTS "public"."lwql_topics"');
      expect(statement).toContain('CREATE VIEW "public"."lwql_topics" AS');
      expect(statement).toContain("END\n$lwql$");
    });

    it("refuses a view body containing the reserved dollar-quote tag", () => {
      expect(() =>
        postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_topics",
          baseRelation: "Topic",
          columns: SIMPLE_COLUMNS,
          rowFilter: `"m"."x" = '$lwql$'`,
        }),
      ).toThrow(/reserved dollar-quote tag/);
    });

    describe("when a readerRole is given", () => {
      it("re-grants it only inside the fallback branch, guarded by a pg_roles probe", () => {
        const statement = postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_topics",
          baseRelation: "Topic",
          columns: SIMPLE_COLUMNS,
          readerRole: "lwql_ro",
        });

        expect(statement).toContain(
          "IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lwql_ro') THEN",
        );
        expect(statement).toContain('GRANT SELECT ON "public"."lwql_topics" TO "lwql_ro"');
        const exceptionAt = statement.indexOf("EXCEPTION");
        const grantAt = statement.indexOf("GRANT SELECT");
        expect(exceptionAt).toBeGreaterThan(-1);
        expect(grantAt).toBeGreaterThan(exceptionAt);
      });
    });

    describe("when no readerRole is given", () => {
      it("emits no GRANT at all", () => {
        const statement = postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_topics",
          baseRelation: "Topic",
          columns: SIMPLE_COLUMNS,
        });

        expect(statement).not.toContain("GRANT SELECT");
      });
    });
  });

  describe("when a hop is malformed", () => {
    const columns = [{ exposed: "TenantId", source: "id", alias: "p" }];

    it("refuses a hop whose alias equals the base alias m", () => {
      expect(() =>
        postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_x",
          baseRelation: "X",
          columns,
          joins: [
            {
              relation: "Project",
              alias: "m",
              on: { from: "teamId", to: "teamId" },
            },
          ],
        }),
      ).toThrow(/lwql provisioning: .*base alias "m"/);
    });

    it("refuses two hops sharing an alias", () => {
      expect(() =>
        postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_x",
          baseRelation: "X",
          columns,
          joins: [
            {
              relation: "Team",
              alias: "t",
              on: { from: "organizationId", to: "organizationId" },
            },
            {
              relation: "Project",
              alias: "t",
              on: { from: "id", to: "teamId" },
            },
          ],
        }),
      ).toThrow(/lwql provisioning: .*reuses alias "t"/);
    });

    it("refuses a hop with an empty relation", () => {
      expect(() =>
        postgresMapping.approvedViewStatement({
          schema: SCHEMA,
          view: "lwql_x",
          baseRelation: "X",
          columns,
          joins: [{ relation: "", alias: "p", on: { from: "teamId", to: "teamId" } }],
        }),
      ).toThrow(/lwql provisioning: .*empty relation/);
    });
  });
});

describe("given the named collection's values an engine table is built on", () => {
  const CONNECTION = {
    host: "postgres.internal",
    port: 5432,
    database: "langwatch",
    user: "lwql_ro",
    password: "reader-password-DO-NOT-LOG",
  };
  const fingerprintOf = (overrides: Partial<typeof CONNECTION> = {}) =>
    postgresMapping.credentialFingerprint({
      connection: { ...CONNECTION, ...overrides },
      schema: "langwatch_db",
    });
  const engineTable = (credentialFingerprint?: string) =>
    postgresMapping.engineTableStatement({
      names: {
        database: "langwatch",
        restrictedUser: "langwatch_lwql",
        settingsProfile: "lwql_restricted",
        keyMapTable: "api_key_tenants",
        tenantSetting: "custom_api_key_hash",
      },
      table: "annotations_pg",
      columns: [{ name: "TenantId", type: "String" }],
      collection: "lwql_postgres_langwatch",
      postgresRelation: "lwql_annotations",
      schema: "langwatch_db",
      ...(credentialFingerprint === undefined ? {} : { credentialFingerprint }),
    });

  describe("when the fingerprint is taken twice from the same values", () => {
    /** @scenario "An engine table carries a fingerprint of the named collection's values, never the password" */
    it("is the same short digest both times", () => {
      expect(fingerprintOf()).toBe(fingerprintOf());
      expect(fingerprintOf()).toMatch(/^[0-9a-f]{16}$/);
    });
  });

  describe("when the password, or any other value, changes", () => {
    /** @scenario "An engine table carries a fingerprint of the named collection's values, never the password" */
    it.each([
      { password: "rotated-reader-password" },
      { host: "postgres.other" },
      { port: 5433 },
      { database: "other" },
      { user: "other_reader" },
    ])("gives a different fingerprint for %o", (change) => {
      expect(fingerprintOf(change)).not.toBe(fingerprintOf());
    });

    /** @scenario "The reconvergence check rebuilds an engine table built before the schema was pinned" */
    it("gives a different fingerprint for another schema", () => {
      const other = postgresMapping.credentialFingerprint({ connection: CONNECTION, schema: "x" });

      expect(other).not.toBe(fingerprintOf());
    });
  });

  describe("when an engine table is stamped with it", () => {
    /** @scenario "An engine table carries a fingerprint of the named collection's values, never the password" */
    it("carries the fingerprint in its comment and never the password", () => {
      const fingerprint = fingerprintOf();
      const statement = engineTable(fingerprint);

      expect(statement).toMatch(
        new RegExp(
          `SETTINGS postgresql_connection_pool_size = \\d+, postgresql_connection_pool_auto_close_connection = 1 COMMENT '[^']*${fingerprint}'$`,
        ),
      );
      expect(statement).toContain(postgresMapping.credentialComment({ fingerprint }));
      expect(statement).not.toContain(CONNECTION.password);
    });

    /** @scenario "Engine tables read the app's PostgreSQL schema" */
    it("names the app schema in its ENGINE clause", () => {
      expect(engineTable()).toContain("table='lwql_annotations', schema='langwatch_db')");
    });

    /** @scenario "No engine table is rebuilt until ClickHouse holds the app's collection values" */
    it("carries no comment while it is unstamped", () => {
      expect(engineTable()).not.toContain("COMMENT");
    });
  });
});

describe("given a PostgreSQL-engine table is mapped", () => {
  const statement = () =>
    postgresMapping.engineTableStatement({
      names: {
        database: "langwatch",
        restrictedUser: "langwatch_lwql",
        settingsProfile: "lwql_restricted",
        keyMapTable: "api_key_tenants",
        tenantSetting: "custom_api_key_hash",
      },
      table: "experiments_pg",
      columns: [{ name: "TenantId", type: "String" }],
      collection: "lwql_postgres_langwatch",
      postgresRelation: "lwql_experiments",
      schema: "langwatch_db",
    });

  describe("when a statement may name it twice at the concurrency cap", () => {
    /** @scenario "A mapped table's pool covers every concurrent statement naming it twice" */
    it("holds two connections per statement at the cap and closes each on release", () => {
      const cap = DEFAULT_LWQL_RESOURCE_LIMITS.maxConcurrentQueriesForUser;

      expect(DEFAULT_POSTGRES_ENGINE_POOL_SIZE).toBeGreaterThanOrEqual(cap * 2);
      expect(statement()).toContain(
        `SETTINGS postgresql_connection_pool_size = ${DEFAULT_POSTGRES_ENGINE_POOL_SIZE}, ` +
          "postgresql_connection_pool_auto_close_connection = 1",
      );
    });
  });

  describe("when its stamp is compared with one built on the old pool of two", () => {
    /** @scenario "A table built with the old pool reads as stale" */
    it("differs, so the drift check rebuilds it", () => {
      const connection = {
        host: "postgres.internal",
        port: 5432,
        database: "langwatch",
        user: "lwql_ro",
        password: "reader-password-DO-NOT-LOG",
      };
      const stampWith = (connectionPoolSize?: number) =>
        postgresMapping.credentialFingerprint({
          connection,
          schema: "langwatch_db",
          ...(connectionPoolSize === undefined ? {} : { connectionPoolSize }),
        });

      expect(stampWith()).not.toBe(stampWith(2));
    });
  });
});
