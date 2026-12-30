/**
 * The key-map table statement on each database engine: a Replicated database gets a replicated key
 * map, and a replace swaps the table in one statement rather than dropping it first.
 * @see specs/lwql/isolation.feature
 */
import { describe, expect, it } from "vitest";

import { LangWatchQLAccessModelService } from "../langwatch-ql-access-model.service.ts";

const accessModel = LangWatchQLAccessModelService.create();

const NAMES = {
  database: "acme_db",
  restrictedUser: "langwatch_lwql_0123456789ab",
  settingsProfile: "langwatch_lwql_0123456789ab_profile",
  keyMapTable: "lwql_project_keys",
  tenantSetting: "custom_lwql_key_hash",
};
const TABLE = "acme_db.lwql_project_keys (KeyHash String, TenantId String)";

describe("given the key-map table statement", () => {
  describe("when the database engine was not read", () => {
    /** @scenario "The shared ClickHouse keeps its local key-map table" */
    it("creates a plain MergeTree only where none exists, as the shared server always has", () => {
      expect(accessModel.keyMapTableStatement({ names: NAMES })).toBe(
        `CREATE TABLE IF NOT EXISTS ${TABLE} ENGINE = MergeTree ORDER BY KeyHash`,
      );
    });
  });

  describe("when the database is Atomic", () => {
    /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
    it("creates a plain MergeTree", () => {
      expect(accessModel.keyMapTableStatement({ names: NAMES, databaseEngine: "Atomic" })).toBe(
        `CREATE TABLE IF NOT EXISTS ${TABLE} ENGINE = MergeTree ORDER BY KeyHash`,
      );
    });
  });

  describe("when the database is Replicated", () => {
    /** @scenario "A pushed key map on a Replicated database is replicated" */
    it("creates a ReplicatedMergeTree whose Keeper path and replica the database supplies", () => {
      expect(accessModel.keyMapTableStatement({ names: NAMES, databaseEngine: "Replicated" })).toBe(
        `CREATE TABLE IF NOT EXISTS ${TABLE} ENGINE = ReplicatedMergeTree ORDER BY KeyHash`,
      );
    });

    /** @scenario "A plain MergeTree key map left on a Replicated database is replaced" */
    it("and asked to replace, swaps the table in one CREATE OR REPLACE", () => {
      expect(
        accessModel.keyMapTableStatement({
          names: NAMES,
          databaseEngine: "Replicated",
          replace: true,
        }),
      ).toBe(`CREATE OR REPLACE TABLE ${TABLE} ENGINE = ReplicatedMergeTree ORDER BY KeyHash`);
    });
  });
});
