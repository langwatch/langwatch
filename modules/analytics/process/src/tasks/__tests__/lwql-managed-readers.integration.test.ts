/**
 * The row policies of two organisations' readers in one database of a real ClickHouse, written by
 * the managed set-up.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 * @vitest-environment node
 */
import { ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import { LWQL_MANAGED_TENANT_SETTING } from "../../rules/lwql-managed-server.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { convergeManaged, dropManagedReader } from "./lwql-managed-server.fixtures.ts";

const SOURCE_TABLE = "trace_summaries";
/** A table whose former policy another user shares, so it is not this reader's to drop. */
const SHARED_TABLE = "stored_spans";
const OTHER_USER = "lwql_managed_readers_other";

const [FIRST, SECOND] = [
  { organizationId: "org-managed-readers-first", tenant: TENANT_A },
  { organizationId: "org-managed-readers-second", tenant: TENANT_B },
].map(({ organizationId, tenant }) => ({
  organizationId,
  tenant,
  reader: privateReaderOf({ organizationId, keyPepper: "lwql-managed-readers-test-pepper" }),
  hash: LangWatchQLCapabilityService.create().organisationBoundCapability({
    organizationId,
    secret: tenant.rawSecret,
  }),
})) as [Organisation, Organisation];

interface Organisation {
  organizationId: string;
  tenant: typeof TENANT_A;
  reader: ReturnType<typeof privateReaderOf>;
  hash: string;
}

interface Policy {
  name: string;
  table: string;
  filter: string;
  readers: string[];
}

describe("given a database on a managed server", () => {
  let harness: LangWatchQLClickHouseHarness;
  let database = "";

  const converge = ({ organizationId, reader }: Organisation) =>
    convergeManaged({ harness, organizationId, reader });

  const policiesOf = ({ reader }: Organisation) =>
    selectRows<Policy>(
      harness.admin,
      `SELECT short_name AS name, table, select_filter AS filter, apply_to_list AS readers ` +
        `FROM system.row_policies WHERE database = '${database}' ` +
        `AND has(apply_to_list, '${reader.username}') ORDER BY table, name`,
    );

  /** The tenants a reader sees, carrying its own organisation's key hash. */
  async function tenantsSeenBy({ reader, hash }: Organisation): Promise<string[]> {
    const client = createClient({
      url: harness.httpUrl,
      username: reader.username,
      password: reader.password,
      log: { level: ClickHouseLogLevel.OFF },
    });
    try {
      const rows = await selectRows<{ TenantId: string }>(
        client,
        `SELECT DISTINCT TenantId FROM ${database}.${SOURCE_TABLE} ORDER BY TenantId ` +
          `SETTINGS ${LWQL_MANAGED_TENANT_SETTING} = '${hash}'`,
      );
      return rows.map((row) => row.TenantId);
    } finally {
      await client.close();
    }
  }

  async function dropReaders(): Promise<void> {
    for (const { reader } of [FIRST, SECOND]) await dropManagedReader({ harness, reader });
    await harness.applyAsAdmin([`DROP USER IF EXISTS ${OTHER_USER}`]);
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "managed_readers",
      facts: "migrated",
      server: "native-when-configured",
    });
    database = harness.factDatabase;
    await dropReaders();
    await harness.applyAsAdmin([`DROP TABLE IF EXISTS ${database}.${LWQL_PROJECT_KEYS_VIEW} SYNC`]);
    await converge(FIRST);
    const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
      url: harness.connectionUrl,
    });
    try {
      await LwqlPushedKeyMapClickHouseRepository.create({ statements }).insertRows({
        database,
        rows: [FIRST, SECOND].map(({ hash, tenant }) => ({
          KeyHash: hash,
          TenantId: tenant.tenantId,
        })),
      });
    } finally {
      await close();
    }
  }, 280_000);

  afterAll(async () => {
    if (harness) {
      await dropReaders();
      await harness.applyAsAdmin([
        `DROP DATABASE IF EXISTS ${database} SYNC`,
        `DROP DATABASE IF EXISTS ${harness.names.database} SYNC`,
      ]);
    }
    await harness?.stop();
  }, 60_000);

  describe("when it is set up again for a reader whose policies have the former names", () => {
    /** @scenario "A row policy with the former name goes once the new one is there" */
    it("drops a policy with the former name once the new one is there", async () => {
      const named = await policiesOf(FIRST);
      const former = named.map((policy) => ({
        ...policy,
        name: policy.name.replace(`${FIRST.reader.username}_`, ""),
      }));
      expect(former.map(({ name }) => name)).toContain(`${SHARED_TABLE}_tenant`);
      await harness.applyAsAdmin([
        `CREATE USER ${OTHER_USER} IDENTIFIED WITH no_password HOST NONE`,
        ...former.map(
          ({ name, table, filter }) =>
            `CREATE ROW POLICY ${name} ON ${database}.${table} USING ${filter} ` +
            `TO ${FIRST.reader.username}${table === SHARED_TABLE ? `, ${OTHER_USER}` : ""}`,
        ),
        ...named.map(({ name, table }) => `DROP ROW POLICY ${name} ON ${database}.${table}`),
      ]);

      await converge(FIRST);

      const after = await policiesOf(FIRST);
      const shared = former.filter(({ table }) => table === SHARED_TABLE).map(({ name }) => name);
      expect(after.filter(({ readers }) => readers.length === 1)).toEqual(named);
      expect(after.filter(({ readers }) => readers.length > 1).map(({ name }) => name)).toEqual(
        shared,
      );
      expect(await tenantsSeenBy(FIRST)).toEqual([TENANT_A.tenantId]);
    });
  });

  describe("when it is set up for a second organisation while the first one's reader may read it", () => {
    /** @scenario "The set-up stops when the database has another reader" */
    it("stops when the database has another reader", async () => {
      const before = await policiesOf(FIRST);

      await expect(converge(SECOND)).rejects.toMatchObject({
        name: "LwqlManagedServerOtherReaderError",
        database,
        readers: [FIRST.reader.username],
      });

      expect(await policiesOf(FIRST)).toEqual(before);
      expect(await policiesOf(SECOND)).toEqual([]);
      expect(
        await selectRows(
          harness.admin,
          `SELECT name FROM system.users WHERE name = '${SECOND.reader.username}'`,
        ),
      ).toEqual([]);
    });
  });

  describe("when it is set up for a second organisation while the first one's reader has no grant", () => {
    /** @scenario "Setting up a second reader leaves the first one's policies as they are" */
    it("keeps the policies of a reader when another one is set up", async () => {
      const before = await policiesOf(FIRST);
      await harness.applyAsAdmin([`REVOKE ALL ON *.* FROM ${FIRST.reader.username}`]);

      await converge(SECOND);

      expect(await policiesOf(FIRST)).toEqual(before);
      expect((await policiesOf(SECOND)).map(({ table }) => table)).toEqual(
        expect.arrayContaining([SOURCE_TABLE, LWQL_PROJECT_KEYS_VIEW]),
      );
      const tables = [SOURCE_TABLE, LWQL_PROJECT_KEYS_VIEW];
      await harness.applyAsAdmin(
        tables.map((table) => `GRANT SELECT ON ${database}.${table} TO ${FIRST.reader.username}`),
      );
      expect(await tenantsSeenBy(FIRST)).toEqual([TENANT_A.tenantId]);
      expect(await tenantsSeenBy(SECOND)).toEqual([TENANT_B.tenantId]);
    });
  });
});
