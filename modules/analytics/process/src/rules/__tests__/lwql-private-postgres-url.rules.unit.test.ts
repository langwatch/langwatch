/** @see specs/private-dataplane/clickhouse-managed-server.feature */
import { privateRouteNameOf } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import {
  parsePrivatePostgresLogins,
  privatePostgresLoginOf,
} from "../lwql-private-postgres-url.rules.ts";

const parse = (source: Record<string, string | undefined>) =>
  parsePrivatePostgresLogins({ source, nameOf: privateRouteNameOf });

const VARIABLE = "LWQL_PRIVATE_POSTGRES_URL__label__org_1";

describe("given a PostgreSQL login for an organization and for a placement", () => {
  describe("when the upgrade reads the logins", () => {
    /** @scenario "A managed server's PostgreSQL login is read from its own variable" */
    it("reads each one's host, port or 5432, database, user and password", () => {
      const parsed = parse({
        [VARIABLE]: "postgresql://reader:p%40ss%2Fword@db.invalid:6432/langwatch",
        LWQL_PRIVATE_POSTGRES_URL__free1__placement_free1:
          "postgres://placed:pw@db.invalid/langwatch",
      });

      expect(privatePostgresLoginOf({ organizationId: "org_1", parsed })).toEqual({
        kind: "login",
        variable: VARIABLE,
        login: {
          host: "db.invalid",
          port: 6432,
          database: "langwatch",
          user: "reader",
          password: "p@ss/word",
        },
      });
      expect(privatePostgresLoginOf({ organizationId: "placement_free1", parsed })).toMatchObject({
        kind: "login",
        login: { port: 5432, user: "placed" },
      });
      expect(privatePostgresLoginOf({ organizationId: "org_2", parsed })).toEqual({
        kind: "absent",
      });
    });
  });
});

describe("given a PostgreSQL login that cannot be read", () => {
  describe("when the upgrade reads it", () => {
    /** @scenario "A PostgreSQL login that cannot be read is refused by the name of its variable" */
    it.each([
      ["no URL", "reader:pw"],
      ["a blank value", ""],
      ["another protocol", "mysql://reader:pw@db.invalid/langwatch"],
      ["no password", "postgresql://reader@db.invalid/langwatch"],
      ["no user", "postgresql://:pw@db.invalid/langwatch"],
      ["no database", "postgresql://reader:pw@db.invalid"],
      ["two path parts", "postgresql://reader:pw@db.invalid/langwatch/public"],
      ["a parameter", "postgresql://reader:pw@db.invalid/langwatch?sslmode=verify-full"],
      ["a broken escape", "postgresql://reader:p%zz@db.invalid/langwatch"],
    ])("refuses %s, naming the variable and nothing of its value", (_case, value) => {
      const parsed = parse({ [VARIABLE]: value });

      expect(privatePostgresLoginOf({ organizationId: "org_1", parsed })).toEqual({
        kind: "refused",
        variables: [VARIABLE],
      });
    });

    /** @scenario "A PostgreSQL login that cannot be read is refused by the name of its variable" */
    it("refuses an organization two variables name, naming both", () => {
      const url = "postgresql://reader:pw@db.invalid/langwatch";
      const other = "LWQL_PRIVATE_POSTGRES_URL__other__org_1";
      const parsed = parse({ [VARIABLE]: url, [other]: url });

      expect(privatePostgresLoginOf({ organizationId: "org_1", parsed })).toEqual({
        kind: "refused",
        variables: [VARIABLE, other],
      });
    });
  });
});

describe("given a PostgreSQL login variable that names no organization", () => {
  describe("when the upgrade reads the logins", () => {
    /** @scenario "A PostgreSQL login that nothing uses is reported by name" */
    it("lists the variable and reads no login from it", () => {
      const parsed = parse({
        LWQL_PRIVATE_POSTGRES_URL__label__: "postgresql://reader:pw@db.invalid/langwatch",
      });

      expect(parsed.ignored).toEqual(["LWQL_PRIVATE_POSTGRES_URL__label__"]);
      expect(parsed.byOrganization.size).toBe(0);
    });
  });
});
