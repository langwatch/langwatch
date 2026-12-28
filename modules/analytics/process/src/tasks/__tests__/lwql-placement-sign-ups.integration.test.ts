/**
 * Organizations that sign up on a placement after its upgrade: the app's own stores write their
 * traces, and LangWatchQL reads those traces beside LangWatch's PostgreSQL datasets.
 * @see specs/private-dataplane/clickhouse-placement.feature
 * @vitest-environment node
 */
import { parseProcessConfig } from "@langwatch/config";
import { openStores, PipelineParticipation, storesOwner } from "@langwatch/process-stores";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SCHEMA,
  setPlacement,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import {
  postgresTenantSeedStatements,
  selectRows,
  UNMAPPED_KEY_HASH,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LWQL_MANAGED_TENANT_SETTING } from "../../rules/lwql-managed-server.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import {
  type ManagedPlacement,
  PROJECT_OUTSIDE,
  startManagedPlacement,
} from "./lwql-managed-placement.fixtures.ts";

const PLACEMENT = "placement_signups";
const READER = privateReaderOf({
  organizationId: PLACEMENT,
  keyPepper: "lwql-placement-sign-ups-test-pepper",
});
/** Two organizations that sign up once the placement is ready. */
const ACME = "signup-acme";
const GLOBEX = "signup-globex";
const TABLE = "trace_summaries";
const TRACES = "SELECT DISTINCT TenantId, TraceId FROM traces ORDER BY TraceId";
const ANNOTATIONS = "SELECT DISTINCT TenantId FROM annotations ORDER BY TenantId";
/** A trace the app wrote on ClickHouse, with the annotations PostgreSQL holds for it. */
const ANNOTATED =
  "SELECT t.TenantId AS tenant, t.TraceId AS trace, count() AS annotations " +
  "FROM traces AS t INNER JOIN annotations AS a ON a.TraceId = t.TraceId " +
  "GROUP BY tenant, trace";

const organizationOf = (project: string) => `${project}-org`;
const traceOf = (project: string) => `${project}-trace-1`;

type Stores = Awaited<ReturnType<typeof openStores>>["members"];

/** The stores as an app process opens them, with the placement's route in its environment. */
async function storesOf({
  shared,
  placement,
  postgres,
}: Record<"shared" | "placement" | "postgres", string>): Promise<Stores> {
  const environment = {
    DATABASE_URL: postgres,
    CLICKHOUSE_URL: shared,
    [`CLICKHOUSE_URL__signups__${PLACEMENT}`]: placement,
  };
  const config = parseProcessConfig({ owners: [storesOwner], environment: {} });
  const { members } = await openStores({
    name: "lwql-placement-sign-ups-test",
    config: config.stores,
    secrets: SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
      storesOwner.name,
      Object.values(storesOwner.secrets),
    ),
    pipelines: PipelineParticipation.producer(),
    production: false,
  });
  return members;
}

describe("given a placement that the upgrade prepared, and organizations that sign up on it", () => {
  let placement: ManagedPlacement;
  let stores: Stores | undefined;
  let executor: ClickHouseLangWatchQLExecutorRepository | undefined;
  let sharedDatabase = "";
  const hashes = new Map<string, string>();

  async function run({ sql, project }: { sql: string; project: string }) {
    if (executor === undefined) throw new Error("the reader is not open yet");
    const { rows } = await executor.execute({
      sql,
      tenantCapability: hashes.get(project) ?? UNMAPPED_KEY_HASH,
      projectIds: [project],
    });
    return rows;
  }

  const storesOpen = () => {
    if (stores === undefined) throw new Error("the stores are not open yet");
    return stores.read("clickhouse");
  };

  const tenantsIn = async (database: string) => {
    const rows = await selectRows<{ TenantId: string }>(
      placement.clickHouse.admin,
      `SELECT DISTINCT TenantId FROM ${database}.${TABLE} ` +
        `WHERE TraceId IN (${[ACME, GLOBEX, PROJECT_OUTSIDE].map((id) => `'${traceOf(id)}'`).join(", ")}) ` +
        "ORDER BY TenantId",
    );
    return rows.map(({ TenantId }) => TenantId);
  };

  beforeAll(async () => {
    placement = await startManagedPlacement({
      suite: "placement_signups",
      placementId: PLACEMENT,
      loginRole: "placement_signups_login",
      reader: READER,
    });
    const { clickHouse, scope, database } = placement;
    await placement.converge({ keyMapMode: "postgres" });

    for (const tenantId of [ACME, GLOBEX]) {
      await scope.applyAll(postgresTenantSeedStatements({ tenantId }));
    }
    const organizationIds = [ACME, GLOBEX].map(organizationOf);
    await setPlacement({ harness: scope, organizationIds, placementId: PLACEMENT });
    for (const project of [ACME, GLOBEX, PROJECT_OUTSIDE]) {
      hashes.set(project, await placement.hashOf(project));
    }

    sharedDatabase = `${database}_shared`;
    await clickHouse.applyAsAdmin([
      `DROP DATABASE IF EXISTS ${sharedDatabase} SYNC`,
      `CREATE DATABASE ${sharedDatabase}`,
      `CREATE TABLE ${sharedDatabase}.${TABLE} AS ${database}.${TABLE}`,
    ]);
    const urlOf = (name: string) => {
      const url = new URL(clickHouse.connectionUrl);
      url.pathname = `/${name}`;
      return url.toString();
    };
    const postgres = new URL(scope.postgres.container.getConnectionUri());
    postgres.searchParams.set("schema", SCHEMA);
    stores = await storesOf({
      shared: urlOf(sharedDatabase),
      placement: urlOf(database),
      postgres: postgres.toString(),
    });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        url: clickHouse.httpUrl,
        username: READER.username,
        password: READER.password,
        database,
        tenantSetting: LWQL_MANAGED_TENANT_SETTING,
      },
      target: "private",
    });
    const at = nowEpochMs() - 60 * 60_000;
    for (const project of [ACME, GLOBEX, PROJECT_OUTSIDE]) {
      const row = { TenantId: project, TraceId: traceOf(project) };
      await storesOpen().insert({
        tenantId: project,
        table: TABLE,
        rows: [{ ...row, OccurredAt: at, CreatedAt: at, UpdatedAt: at }],
      });
    }
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await stores?.close();
    if (sharedDatabase !== "") {
      await placement.clickHouse.applyAsAdmin([`DROP DATABASE IF EXISTS ${sharedDatabase} SYNC`]);
    }
    await placement?.stop();
  }, 60_000);

  /** @scenario "A sign-up on a placement reads its traces beside its PostgreSQL rows" */
  it("stores their traces on the placement, and those of another organization elsewhere", async () => {
    expect(await tenantsIn(placement.database)).toEqual([ACME, GLOBEX]);
    expect(await tenantsIn(sharedDatabase)).toEqual([PROJECT_OUTSIDE]);
  });

  /** @scenario "A sign-up on a placement reads its traces beside its PostgreSQL rows" */
  it.each([ACME, GLOBEX])("answers %s its own traces and annotations in one query", async (own) => {
    expect(await run({ sql: ANNOTATIONS, project: own })).toEqual([{ TenantId: own }]);
    expect(await run({ sql: TRACES, project: own })).toEqual([
      { TenantId: own, TraceId: traceOf(own) },
    ]);
    expect(await run({ sql: ANNOTATED, project: own })).toEqual([
      { tenant: own, trace: traceOf(own), annotations: 1 },
    ]);
  });

  /** @scenario "Sign-ups on one placement are refused each other's rows" */
  it("shows neither sign-up the rows of the other, by name or by a query over both", async () => {
    for (const [own, other] of [
      [ACME, GLOBEX],
      [GLOBEX, ACME],
    ] as const) {
      for (const from of ["annotations", "traces"]) {
        const sql = `SELECT TenantId FROM ${from} WHERE TenantId = '${other}'`;
        expect(await run({ sql, project: own }), `${own} asks ${from}`).toEqual([]);
      }
    }
    await expect(
      storesOpen().query({
        tenantId: ACME,
        tenantIds: [ACME, GLOBEX],
        table: TABLE,
        sql: `SELECT TraceId FROM ${TABLE} WHERE TenantId IN ({tenantIds:Array(String)})`,
        params: { tenantIds: [ACME, GLOBEX] },
      }),
    ).rejects.toMatchObject({ violation: { kind: "tenant-set-spans-organizations" } });
  });

  /** @scenario "Sign-ups on one placement are refused each other's rows" */
  it("answers an organization elsewhere, and a project it does not know, with no rows", async () => {
    for (const project of [PROJECT_OUTSIDE, "project-unknown"]) {
      expect(await run({ sql: ANNOTATIONS, project }), project).toEqual([]);
      expect(await run({ sql: TRACES, project }), project).toEqual([]);
      expect(await run({ sql: ANNOTATED, project }), project).toEqual([]);
    }
  });

  /** @scenario "An organization that leaves a placement is no longer read there" */
  it("reads neither its traces nor its annotations there once it left", async () => {
    const { scope } = placement;
    const organizationIds = [organizationOf(GLOBEX)];
    await setPlacement({ harness: scope, organizationIds, placementId: null });

    expect(await tenantsIn(placement.database)).toEqual([ACME, GLOBEX]);
    expect(await run({ sql: ANNOTATIONS, project: GLOBEX })).toEqual([]);
    expect(await run({ sql: TRACES, project: GLOBEX })).toEqual([]);
    expect(await run({ sql: ANNOTATED, project: ACME })).toHaveLength(1);
  });
});
