/**
 * A pushed key map on a two-replica Replicated database (hybrid-key-map-spikes, Finding 0): the
 * converge's key-map statement, a push through one replica, rows on both. Replica databases hold
 * no migrated facts, so only the key-map step of the converge runs here.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import { LangWatchQLSelfProvisioningService } from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import {
  carryCapability,
  selectRows,
  TENANT_A,
  TENANT_B,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { readPushedKeyMapTable } from "../lwql-private-targets.task.ts";

const accessModel = LangWatchQLAccessModelService.create();
const selfProvisioning = LangWatchQLSelfProvisioningService.create();
const lwqlCapability = LangWatchQLCapabilityService.create();

const TENANT_SETTING = LWQL_CONNECTION_DEFAULTS.tenantSetting;
const ORG = "org-pushed-replicated";
const READER_PASSWORD = "lwql-pushed-replicas-reader-password";

const boundHash = (rawSecret: string) =>
  lwqlCapability.organisationBoundCapability({ organizationId: ORG, secret: rawSecret });

/**
 * Comma-joined admin URLs of r1 and r2 in LWQL_TEST_CLICKHOUSE_REPLICA_URLS turn this on, as the
 * key-map check's S2 suite: two replicas of one shard over Keeper (user-space binaries).
 */
const replicaUrls = (process.env.LWQL_TEST_CLICKHOUSE_REPLICA_URLS ?? "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => url !== "");

const namesOf = (database: string): LangWatchQLNames => ({
  database,
  restrictedUser: `${database}_reader`,
  settingsProfile: `${database}_reader_profile`,
  keyMapTable: LWQL_PROJECT_KEYS_VIEW,
  tenantSetting: TENANT_SETTING,
});

/** The pushed converge's key-map statement, composed exactly as the converge composes it. */
async function convergeKeyMap({ url, names }: { url: string; names: LangWatchQLNames }) {
  const repository = ClickHouseLangWatchQLProvisioningRepository.open({ url });
  try {
    const pushedKeyMap = await readPushedKeyMapTable({ repository, names });
    const statements = selfProvisioning
      .clickHouseStatements({
        names,
        restrictedPassword: READER_PASSWORD,
        sourceDatabase: names.database,
        postgres: { endpoint: { host: "", port: 0, database: "" }, readerPassword: "" },
        schema: "lwql_scoped",
        includeAppFunctions: false,
        mode: "rendered",
        pushedKeyMap,
      })
      .filter(
        (statement) =>
          statement.startsWith("CREATE ") &&
          statement.includes(`${names.database}.${names.keyMapTable} (KeyHash String`),
      );
    expect(statements).toHaveLength(1);
    await repository.runStatements({ statements });
  } finally {
    await repository.close();
  }
}

/** The reconcile's own write, through r1's admin only. */
async function pushThroughFirstReplica({ database }: { database: string }): Promise<void> {
  const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
    url: replicaUrls[0],
  });
  try {
    await LwqlPushedKeyMapClickHouseRepository.create({ statements }).insertRows({
      database,
      rows: [TENANT_A, TENANT_B].map((tenant) => ({
        KeyHash: boundHash(tenant.rawSecret),
        TenantId: tenant.tenantId,
      })),
    });
  } finally {
    await close();
  }
}

async function scalar({ admin, sql }: { admin: ClickHouseClient; sql: string }): Promise<string> {
  const [row] = await selectRows<{ value: string | number }>(admin, sql);
  return String(row?.value ?? "");
}

/** One Replicated database across both replicas, each a replica of the database itself. */
async function createReplicatedDatabase({
  admins,
  database,
}: {
  admins: readonly ClickHouseClient[];
  database: string;
}): Promise<void> {
  const keeperPath = `/lwql-test/${database}-${Date.now()}`;
  for (const [index, admin] of admins.entries()) {
    await admin.command({
      query:
        `CREATE DATABASE IF NOT EXISTS ${database} ` +
        `ENGINE = Replicated('${keeperPath}', 's1', 'r${index + 1}')`,
    });
  }
}

/** Engine, `system.replicas` entry and row count of the key map on one replica, once synced. */
async function keyMapOn({ admin, database }: { admin: ClickHouseClient; database: string }) {
  await admin.command({ query: `SYSTEM SYNC DATABASE REPLICA ${database}` });
  await admin.command({ query: `SYSTEM SYNC REPLICA ${database}.${LWQL_PROJECT_KEYS_VIEW}` });
  const where = `database = '${database}' AND name = '${LWQL_PROJECT_KEYS_VIEW}'`;
  return {
    engine: await scalar({
      admin,
      sql: `SELECT engine AS value FROM system.tables WHERE ${where}`,
    }),
    replicas: Number(
      await scalar({
        admin,
        sql:
          `SELECT count() AS value FROM system.replicas ` +
          `WHERE database = '${database}' AND table = '${LWQL_PROJECT_KEYS_VIEW}'`,
      }),
    ),
    rows: Number(
      await scalar({
        admin,
        sql: `SELECT count() AS value FROM ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      }),
    ),
  };
}

describe.runIf(replicaUrls.length === 2)("given a pushed server of two replicas", () => {
  const admins: ClickHouseClient[] = [];
  const opened: ClickHouseClient[] = [];
  const fresh = `test_lwql_pushed_fresh_${process.pid}`;
  const left = `test_lwql_pushed_left_${process.pid}`;
  const leftNames = namesOf(left);

  beforeAll(async () => {
    admins.push(...replicaUrls.map((url) => createClient({ url })));
    await createReplicatedDatabase({ admins, database: fresh });
    await createReplicatedDatabase({ admins, database: left });
    const [r1] = admins;
    // An earlier build's key map, a plain MergeTree, with the reader's self-policy on r1.
    const statements = [
      `CREATE TABLE ${left}.${LWQL_PROJECT_KEYS_VIEW} (KeyHash String, TenantId String) ` +
        "ENGINE = MergeTree ORDER BY KeyHash",
      accessModel.settingsProfileStatement({ names: leftNames }),
      accessModel.restrictedUserStatement({ names: leftNames, password: READER_PASSWORD }),
      accessModel.grantStatement({ names: leftNames, table: LWQL_PROJECT_KEYS_VIEW }),
      `CREATE ROW POLICY OR REPLACE ${accessModel.keyMapPolicyName(LWQL_PROJECT_KEYS_VIEW)} ` +
        `ON ${left}.${LWQL_PROJECT_KEYS_VIEW} USING ${accessModel.keyMapSelfFilter(leftNames)} ` +
        `TO ${leftNames.restrictedUser}`,
    ];
    for (const query of statements) await r1!.command({ query });
    await convergeKeyMap({ url: replicaUrls[0]!, names: namesOf(fresh) });
    await convergeKeyMap({ url: replicaUrls[0]!, names: leftNames });
    await pushThroughFirstReplica({ database: fresh });
    await pushThroughFirstReplica({ database: left });
  }, 300_000);

  afterAll(async () => {
    await Promise.all(opened.map((client) => client.close()));
    const [r1] = admins;
    await r1?.command({
      query:
        `DROP ROW POLICY IF EXISTS ${accessModel.keyMapPolicyName(LWQL_PROJECT_KEYS_VIEW)} ` +
        `ON ${left}.${LWQL_PROJECT_KEYS_VIEW}`,
    });
    await r1?.command({ query: `DROP USER IF EXISTS ${leftNames.restrictedUser}` });
    await r1?.command({ query: `DROP SETTINGS PROFILE IF EXISTS ${leftNames.settingsProfile}` });
    for (const admin of admins) {
      await admin.command({ query: `DROP DATABASE IF EXISTS ${fresh} SYNC` });
      await admin.command({ query: `DROP DATABASE IF EXISTS ${left} SYNC` });
      await admin.close();
    }
  });

  describe("when the upgrade converges a Replicated database holding no key map", () => {
    /** @scenario "A pushed key map on a Replicated database is replicated" */
    it("creates a ReplicatedMergeTree listed in system.replicas on both replicas", async () => {
      for (const admin of admins) {
        const keyMap = await keyMapOn({ admin, database: fresh });

        expect(keyMap.engine).toBe("ReplicatedMergeTree");
        expect(keyMap.replicas).toBe(1);
      }
    });

    /** @scenario "A pushed key map on a Replicated database is replicated" */
    it("holds every row on both replicas after a push through one", async () => {
      const counts: number[] = [];
      for (const admin of admins) counts.push((await keyMapOn({ admin, database: fresh })).rows);

      expect(counts).toEqual([2, 2]);
    });
  });

  describe("when the upgrade converges a Replicated database holding a plain MergeTree key map", () => {
    /** @scenario "A plain MergeTree key map left on a Replicated database is replaced" */
    it("replaces it with a ReplicatedMergeTree holding every row on both replicas", async () => {
      for (const admin of admins) {
        const keyMap = await keyMapOn({ admin, database: left });

        expect(keyMap.engine).toBe("ReplicatedMergeTree");
        expect(keyMap.replicas).toBe(1);
        expect(keyMap.rows).toBe(2);
      }
    });

    /** @scenario "A plain MergeTree key map left on a Replicated database is replaced" */
    it("keeps the reader's self-policy, so the reader reads only its own project's row", async () => {
      const reader = createClient({
        url: replicaUrls[0],
        username: leftNames.restrictedUser,
        password: READER_PASSWORD,
        log: { level: ClickHouseLogLevel.OFF },
      });
      opened.push(reader);
      carryCapability({
        client: reader,
        setting: TENANT_SETTING,
        capability: boundHash(TENANT_A.rawSecret),
        projectIds: [TENANT_A.tenantId],
      });

      const rows = await selectRows<{ TenantId: string }>(
        reader,
        `SELECT TenantId FROM ${left}.${LWQL_PROJECT_KEYS_VIEW} ORDER BY TenantId`,
      );
      const policies = await selectRows<{ short_name: string }>(
        admins[0]!,
        `SELECT short_name FROM system.row_policies ` +
          `WHERE database = '${left}' AND table = '${LWQL_PROJECT_KEYS_VIEW}'`,
      );

      expect(rows).toEqual([{ TenantId: TENANT_A.tenantId }]);
      expect(policies.map((policy) => policy.short_name)).toEqual([
        accessModel.keyMapPolicyName(LWQL_PROJECT_KEYS_VIEW),
      ]);
    });
  });
});
