/**
 * The statement a run sends: the capability's own SETTINGS clause, and on a pushed placement only,
 * the cross-joined key-map check with its two bound parameters (plan §2.5).
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LWQL_GUARD_COUNT_PARAMETER,
  LWQL_GUARD_PROJECTS_PARAMETER,
  LWQL_KEY_MAP_INCOMPLETE,
  withTenantCapability,
} from "../langwatch-ql-tenant-capability.rules.ts";

const SETTING = "custom_api_key_hash";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const CAPABILITY = `${HASH_A},${HASH_B}`;
const PROJECT_IDS = ["project-a", "project-b"];
const STATEMENT = "SELECT TraceId FROM traces ORDER BY TraceId LIMIT 10";

/** The module's own source, outside tests: where a second builder of the check would hide. */
const SOURCE_ROOT = join(import.meta.dirname, "..", "..");
const BUILDER = join(SOURCE_ROOT, "rules", "langwatch-ql-tenant-capability.rules.ts");

function productionSources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === "__tests__" ? [] : productionSources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

const pushed = () =>
  withTenantCapability({
    sql: STATEMENT,
    setting: SETTING,
    capability: CAPABILITY,
    projectIds: PROJECT_IDS,
    keyMapGuard: { database: "acme_db", projectIds: PROJECT_IDS },
  });

describe("given a run on a pushed placement", () => {
  describe("when withTenantCapability builds it", () => {
    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("wraps the statement in the cross join over the server's own key map", () => {
      const { sql } = pushed();

      expect(sql).toBe(
        `SELECT q.* FROM (\n${STATEMENT}\n) AS q\n` +
          "CROSS JOIN (\n" +
          "SELECT throwIf(\n" +
          "    (SELECT uniqExact(t) FROM (\n" +
          "       SELECT any(TenantId) AS t FROM acme_db.lwql_project_keys\n" +
          `       WHERE has(splitByChar(',', getSetting('${SETTING}')), KeyHash)\n` +
          "       GROUP BY KeyHash HAVING uniqExact(TenantId) = 1)\n" +
          "     WHERE has({lwql_guard_projects:Array(String)}, t)) != {lwql_guard_count:UInt32},\n" +
          "    'lwql_key_map_incomplete') AS lwql_guard\n" +
          ") AS lwql_g\n" +
          `SETTINGS ${SETTING} = '${CAPABILITY}', log_comment = 'lwql:project=project-a,project-b'`,
      );
    });

    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("reads a local copy with FINAL, so a replaced key row does not count", () => {
      const { sql } = withTenantCapability({
        sql: STATEMENT,
        setting: SETTING,
        capability: CAPABILITY,
        projectIds: PROJECT_IDS,
        keyMapGuard: { database: "acme_db", projectIds: PROJECT_IDS, isLocalCopy: true },
      });

      expect(sql).toBe(
        pushed().sql.replace("acme_db.lwql_project_keys", "acme_db.lwql_project_keys_local FINAL"),
      );
    });

    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("binds the project ids as an array and the count of the capability's distinct hashes", () => {
      const { parameters } = withTenantCapability({
        sql: STATEMENT,
        setting: SETTING,
        capability: `${HASH_A},${HASH_B},${HASH_A}`,
        projectIds: PROJECT_IDS,
        keyMapGuard: { database: "acme_db", projectIds: PROJECT_IDS },
      });

      expect(parameters).toEqual({
        [LWQL_GUARD_PROJECTS_PARAMETER]: PROJECT_IDS,
        [LWQL_GUARD_COUNT_PARAMETER]: 2,
      });
    });

    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("never inlines a project id or a hash into the check, and keeps one SETTINGS clause", () => {
      const { sql } = pushed();
      const check = sql.slice(sql.indexOf("CROSS JOIN"), sql.indexOf("\nSETTINGS"));

      for (const value of [...PROJECT_IDS, HASH_A, HASH_B]) expect(check).not.toContain(value);
      expect(sql.match(/\bSETTINGS\b/g)).toHaveLength(1);
    });

    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("is the cross-join shape, never a WHERE or WITH guard the row policy can starve", () => {
      const { sql } = pushed();

      expect(sql).toMatch(/\) AS q\nCROSS JOIN \(/);
      expect(sql).not.toMatch(/WHERE\s+throwIf/i);
      expect(sql).not.toMatch(/WITH\s+throwIf/i);
      expect(sql).not.toMatch(/lwql_guard\s*=\s*0/);
    });

    it("binds a count of zero for the empty capability, which then reads zero rows", () => {
      const { parameters } = withTenantCapability({
        sql: STATEMENT,
        setting: SETTING,
        capability: "",
        projectIds: [],
        keyMapGuard: { database: "acme_db", projectIds: [] },
      });

      expect(parameters).toEqual({
        [LWQL_GUARD_PROJECTS_PARAMETER]: [],
        [LWQL_GUARD_COUNT_PARAMETER]: 0,
      });
    });

    it("keeps a caller's trailing line comment from swallowing the closing parenthesis", () => {
      const { sql } = withTenantCapability({
        sql: "SELECT 1 -- a trailing comment;",
        setting: SETTING,
        capability: HASH_A,
        projectIds: ["project-a"],
        keyMapGuard: { database: "acme_db", projectIds: ["project-a"] },
      });

      expect(sql.startsWith("SELECT q.* FROM (\nSELECT 1 -- a trailing comment\n) AS q\n")).toBe(
        true,
      );
    });

    /** @scenario "A result column may carry any name, a wrapper's own included" */
    it("reads the statement under another name when one of its columns is named q", () => {
      const { sql } = withTenantCapability({
        sql: "SELECT TraceId, 1 AS q FROM traces",
        setting: SETTING,
        capability: HASH_A,
        projectIds: ["project-a"],
        keyMapGuard: { database: "acme_db", projectIds: ["project-a"] },
      });

      expect(sql).toMatch(/^SELECT q_2\.\* FROM \(\n.*\n\) AS q_2\nCROSS JOIN/);
    });

    it("refuses a key map database that is not a plain identifier", () => {
      expect(() =>
        withTenantCapability({
          sql: STATEMENT,
          setting: SETTING,
          capability: HASH_A,
          projectIds: ["project-a"],
          keyMapGuard: { database: "acme_db.x; DROP", projectIds: ["project-a"] },
        }),
      ).toThrow("not a plain identifier");
    });
  });
});

describe("given a run on a shared or a postgres-mode placement", () => {
  describe("when withTenantCapability builds it with no key-map guard", () => {
    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    /** @scenario "Shared and postgres-mode runs are unchanged" */
    it("sends the statement with only its SETTINGS clause, as before, and binds nothing", () => {
      expect(
        withTenantCapability({
          sql: `${STATEMENT};`,
          setting: SETTING,
          capability: CAPABILITY,
          projectIds: PROJECT_IDS,
        }),
      ).toEqual({
        sql:
          `${STATEMENT}\nSETTINGS ${SETTING} = '${CAPABILITY}', ` +
          "log_comment = 'lwql:project=project-a,project-b'",
        parameters: {},
      });
    });
  });
});

describe("given the module's production source", () => {
  /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
  it("builds the key-map check's message and calls throwIf in one file only", () => {
    const builders = productionSources(SOURCE_ROOT).filter((path) => {
      const text = readFileSync(path, "utf8");
      const quoted = new RegExp(`["']${LWQL_KEY_MAP_INCOMPLETE}["']`);
      return quoted.test(text) || /\bthrowIf\s*\(/.test(text);
    });

    expect(builders.map((path) => relative(SOURCE_ROOT, path))).toEqual([
      relative(SOURCE_ROOT, BUILDER),
    ]);
  });
});
