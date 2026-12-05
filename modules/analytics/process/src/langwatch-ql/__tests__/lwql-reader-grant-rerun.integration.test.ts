/**
 * ADR-217 §4: re-provisioning alters the LangWatchQL reader in place and replaces its grants in
 * one statement, and the view gate reads the reader's grants and view bodies from the server.
 * Spec: modules/trace/specs/trace-removal.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../__tests__/migrated-clickhouse.harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import {
  LangWatchQLAccessModelDefinitionService,
  type LwqlAccessModelDefinition,
} from "../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../services/langwatch-ql-access-model.service.ts";
import { restrictedReaderCredentials } from "./lwql-clickhouse-harness.ts";

const run = nanoid(8)
  .replace(/[^a-zA-Z0-9]/g, "x")
  .toLowerCase();
const READER = restrictedReaderCredentials();
const NAMES: LangWatchQLNames = {
  database: `lwql_rerun_${run}`,
  restrictedUser: `lwql_rerun_${run}_reader`,
  settingsProfile: `lwql_rerun_${run}_profile`,
  keyMapTable: "api_key_tenants",
  tenantSetting: "custom_api_key_hash",
};
const DB = NAMES.database;

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();
const base = accessModelDefinition.build({
  names: NAMES,
  passwordSha256Hex: READER.passwordSha256Hex,
  namedCollection: {
    collection: `lwql_rerun_${run}`,
    host: "postgres.invalid",
    port: 5432,
    database: "app",
    user: "lwql_ro",
    password: "unused",
  },
  sourceDatabase: DB,
  views: [],
});
const FIRST: LwqlAccessModelDefinition = {
  ...base,
  grants: [
    { database: DB, table: "facts", columns: ["TenantId", "TraceId", "Secret"] },
    { database: DB, table: "dropped" },
  ],
};
const SECOND: LwqlAccessModelDefinition = {
  ...base,
  grants: [
    { database: DB, table: "facts", columns: ["TenantId", "TraceId"] },
    { database: DB, table: "added" },
  ],
};

let admin: ClickHouseClient;
let adminUrl: string;
let repository: ClickHouseLangWatchQLProvisioningRepository;

async function rows<T>(query: string, params: Record<string, unknown> = {}): Promise<T[]> {
  const result = await admin.query({ query, query_params: params, format: "JSONEachRow" });
  return result.json<T>();
}

async function entityIds(): Promise<{ user?: string; profile?: string }> {
  const [user] = await rows<{ id: string }>(
    "SELECT toString(id) AS id FROM system.users WHERE name = {name:String}",
    { name: NAMES.restrictedUser },
  );
  const [profile] = await rows<{ id: string }>(
    "SELECT toString(id) AS id FROM system.settings_profiles WHERE name = {name:String}",
    { name: NAMES.settingsProfile },
  );
  return { user: user?.id, profile: profile?.id };
}

async function grantsHeld(): Promise<string[]> {
  const held = await rows<{ grant: string }>(
    "SELECT concat(table, '.', ifNull(column, '*')) AS grant FROM system.grants " +
      "WHERE user_name = {name:String} ORDER BY grant",
    { name: NAMES.restrictedUser },
  );
  return held.map((row) => row.grant);
}

async function apply(definition: LwqlAccessModelDefinition): Promise<void> {
  await repository.runStatements({ statements: accessModelDefinition.renderDdl(definition) });
}

beforeAll(async () => {
  const migrated = await startMigratedClickHouse();
  admin = migrated.client;
  adminUrl = migrated.url;
  repository = ClickHouseLangWatchQLProvisioningRepository.open({ url: migrated.url });
  for (const query of [
    `DROP DATABASE IF EXISTS ${DB}`,
    `CREATE DATABASE ${DB}`,
    `CREATE TABLE ${DB}.facts (TenantId String, TraceId String, Secret String) ENGINE = MergeTree ORDER BY TenantId`,
    `CREATE TABLE ${DB}.dropped (TenantId String) ENGINE = MergeTree ORDER BY TenantId`,
    `CREATE TABLE ${DB}.added (TenantId String) ENGINE = MergeTree ORDER BY TenantId`,
    `CREATE TABLE ${DB}.${NAMES.keyMapTable} (KeyHash String, TenantId String) ENGINE = MergeTree ORDER BY KeyHash`,
    `CREATE TABLE ${DB}.trace_removals (TenantId String, TraceId String) ENGINE = MergeTree ORDER BY TenantId`,
    `CREATE VIEW ${DB}.reads_removals AS SELECT TenantId FROM ${DB}.facts ` +
      `WHERE TraceId NOT IN (SELECT TraceId FROM ${DB}.trace_removals)`,
    `CREATE VIEW ${DB}.reads_facts AS SELECT TenantId FROM ${DB}.facts`,
  ]) {
    await admin.command({ query });
  }
}, 240_000);

afterAll(async () => {
  for (const policy of base.rowPolicies) {
    await admin.command({
      query: `DROP ROW POLICY IF EXISTS ${policy.name} ON ${policy.database}.${policy.table}`,
    });
  }
  await admin.command({ query: `DROP USER IF EXISTS ${NAMES.restrictedUser}` });
  await admin.command({ query: `DROP SETTINGS PROFILE IF EXISTS ${NAMES.settingsProfile}` });
  await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
  await repository.close();
});

describe("when LangWatchQL provisioning runs again over a reader it already made", () => {
  /** @scenario "Re-provisioning LangWatch SQL never leaves its reader without a grant" */
  it("keeps the same reader and profile, adds the new grant and revokes the dropped ones", async () => {
    await apply(FIRST);
    const before = await entityIds();
    expect(before.user).toBeDefined();
    expect(before.profile).toBeDefined();
    expect(await grantsHeld()).toEqual([
      "dropped.*",
      "facts.Secret",
      "facts.TenantId",
      "facts.TraceId",
    ]);

    await apply(SECOND);

    expect(await entityIds()).toEqual(before);
    expect(await grantsHeld()).toEqual(["added.*", "facts.TenantId", "facts.TraceId"]);
  });

  /** @scenario "Re-provisioning LangWatch SQL never leaves its reader without a grant" */
  it("lets the reader read what it still holds and refuses what was revoked", async () => {
    await apply(SECOND);
    const url = new URL(adminUrl);
    url.username = NAMES.restrictedUser;
    url.password = READER.password;
    const reader = createClient({ url: url.toString() });
    try {
      await expect(
        reader.query({ query: `SELECT TenantId FROM ${DB}.facts`, format: "JSONEachRow" }),
      ).resolves.toBeDefined();
      await expect(
        reader.query({ query: `SELECT Secret FROM ${DB}.facts`, format: "JSONEachRow" }),
      ).rejects.toThrow(/ACCESS_DENIED|Not enough privileges/);
    } finally {
      await reader.close();
    }
  });
});

describe("when the view gate asks the server about the reader's removals grant", () => {
  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("counts a grant as held only when every asked column is granted", async () => {
    await apply(SECOND);
    const ask = (table: string, columns: string[]) =>
      repository.holdsSelectGrant({ user: NAMES.restrictedUser, database: DB, table, columns });

    expect(await ask("facts", ["TenantId", "TraceId"])).toBe(true);
    expect(await ask("facts", ["TenantId", "TraceId", "Secret"])).toBe(false);
    expect(await ask("added", ["TenantId"])).toBe(true);
    expect(await ask("trace_removals", ["TenantId", "TraceId"])).toBe(false);
  });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("names only the present views whose stored body reads the removals", async () => {
    expect(
      await repository.findViewsNaming({
        database: DB,
        views: ["reads_removals", "reads_facts", "never_created"],
        relation: "trace_removals",
      }),
    ).toEqual(["reads_removals"]);
  });
});
