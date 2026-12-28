/**
 * The local key map of a managed ClickHouse that a placement of two organizations shares: the real
 * upgrade, a real PostgreSQL login, and the router's own runs, which copy the rows they lack.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  ORG_B,
  PROJECT_A,
  PROJECT_B,
  SCHEMA,
  type ScopeHarness,
  setPlacement,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import {
  CLICKHOUSE_ERROR_CODE,
  expectClickHouseError,
  type LangWatchQLClickHouseHarness,
  selectRows,
  UNMAPPED_KEY_HASH,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import type { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import { LWQL_LOCAL_KEY_MAP_TABLE } from "../../rules/lwql-local-key-map.rules.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { addProject, routerOfOneProcess } from "./lwql-local-key-map.fixtures.ts";
import {
  type ManagedPlacement,
  PROJECT_OUTSIDE,
  startManagedPlacement,
} from "./lwql-managed-placement.fixtures.ts";

const PLACEMENT = "placement_local_keys";
const LOGIN = "local_keys_login";
const READER = privateReaderOf({
  organizationId: PLACEMENT,
  keyPepper: "lwql-local-keys-test-pepper",
});
const TRACES = "SELECT DISTINCT TenantId FROM traces ORDER BY TenantId";
const ANNOTATIONS = "SELECT DISTINCT TenantId FROM annotations ORDER BY TenantId";
const UNCOVERED = { code: "lwql_unavailable", retryable: true };

describe("given a placement of two organizations on a managed server with a local key map", () => {
  let placement: ManagedPlacement;
  let clickHouse: LangWatchQLClickHouseHarness;
  let scope: ScopeHarness;
  let database = "";
  const routers: RoutedLangWatchQLExecutorRepository[] = [];
  let router: RoutedLangWatchQLExecutorRepository;

  const converge = (keyMapMode: LwqlKeyMapMode = "local") => placement.converge({ keyMapMode });

  const makeProject = (id: string) => addProject({ placement, id });
  function newProcess(keyMapMode: LwqlKeyMapMode = "local") {
    const made = routerOfOneProcess({
      placement,
      placementId: PLACEMENT,
      reader: READER,
      keyMapMode,
    });
    routers.push(made);
    return made;
  }

  /** What a run of the project returns, with its own key's hash unless another is given. */
  async function run({
    sql,
    project,
    hash,
    through = router,
  }: {
    sql: string;
    project: string;
    hash?: string;
    through?: RoutedLangWatchQLExecutorRepository;
  }) {
    const { executor } = await through.resolveRoute({ tenantIds: [project] });
    const { rows } = await executor.execute({
      sql,
      tenantCapability: hash ?? (await placement.hashOf(project)),
      projectIds: [project],
    });
    return rows;
  }

  const keyRowsOf = (project: string) =>
    selectRows<{ KeyHash: string }>(
      clickHouse.admin,
      `SELECT KeyHash FROM ${database}.${LWQL_LOCAL_KEY_MAP_TABLE} FINAL ` +
        `WHERE TenantId = '${project}'`,
    );
  const projectsHeld = async () =>
    (
      await selectRows<{ TenantId: string }>(
        clickHouse.admin,
        `SELECT TenantId FROM ${database}.${LWQL_LOCAL_KEY_MAP_TABLE} FINAL ORDER BY TenantId`,
      )
    ).map(({ TenantId }) => TenantId);

  /** PostgreSQL refuses the server's login while `read` runs. */
  async function withoutLogin<T>(read: () => Promise<T>): Promise<T> {
    await scope.applyAll([`ALTER ROLE ${LOGIN} NOLOGIN`]);
    try {
      return await read();
    } finally {
      await scope.applyAll([`ALTER ROLE ${LOGIN} LOGIN`]);
    }
  }

  beforeAll(async () => {
    placement = await startManagedPlacement({
      suite: "managed_local_keys",
      placementId: PLACEMENT,
      loginRole: LOGIN,
      reader: READER,
    });
    ({ clickHouse, scope, database } = placement);
    await converge("postgres");
    await converge();
    router = newProcess();
  }, 600_000);

  afterAll(async () => {
    await Promise.all(routers.map((each) => each.close()));
    await placement?.stop();
  }, 60_000);

  describe("when the server changed from the PostgreSQL key map to the local one", () => {
    /** @scenario "The upgrade fills a local key map before a query can depend on it" */
    it("filled it before the first view or row policy read it", async () => {
      await clickHouse.applyAsAdmin(["SYSTEM FLUSH LOGS"]);
      const [order] = await selectRows<{ filled: string; used: string }>(
        clickHouse.admin,
        `SELECT toString(minIf(event_time_microseconds, query LIKE 'INSERT INTO%')) AS filled, ` +
          `toString(minIf(event_time_microseconds, query LIKE '%VIEW%' OR query LIKE '%POLICY%')) AS used ` +
          `FROM system.query_log WHERE type = 'QueryFinish' ` +
          `AND query NOT LIKE '%query_log%' AND query LIKE '%${database}.${LWQL_LOCAL_KEY_MAP_TABLE}%'`,
      );

      expect(await projectsHeld()).toEqual([PROJECT_A, PROJECT_B]);
      expect(order?.filled).toMatch(/^20/);
      expect((order?.filled ?? "") < (order?.used ?? "")).toBe(true);
    });

    /** @scenario "The upgrade fills a local key map before a query can depend on it" */
    it("lets the reader read the local key map and not the PostgreSQL one", async () => {
      const reader = createClient({
        url: clickHouse.httpUrl,
        username: READER.username,
        password: READER.password,
        log: { level: ClickHouseLogLevel.OFF },
      });
      const rowsOf = (table: string) => () =>
        selectRows(reader, `SELECT TenantId FROM ${database}.${table}`);
      try {
        expect(await rowsOf(LWQL_LOCAL_KEY_MAP_TABLE)()).toEqual([]);
        await expectClickHouseError(
          rowsOf(LWQL_PROJECT_KEYS_VIEW),
          CLICKHOUSE_ERROR_CODE.ACCESS_DENIED,
          "the reader over the PostgreSQL key map",
        );
      } finally {
        await reader.close();
      }
    });
  });

  describe("when a project of each organization runs a query", () => {
    /** @scenario "Organisations on one placement each read only their own rows through a local key map" */
    it("reads its own rows alone, whatever project the statement names", async () => {
      const other = { [PROJECT_A]: PROJECT_B, [PROJECT_B]: PROJECT_A };
      for (const project of [PROJECT_A, PROJECT_B]) {
        for (const sql of [TRACES, ANNOTATIONS]) {
          expect(await run({ sql, project })).toEqual([{ TenantId: project }]);
        }
        for (const from of ["traces", "annotations", "annotations_pg", LWQL_LOCAL_KEY_MAP_TABLE]) {
          const sql = `SELECT TenantId FROM ${from} WHERE TenantId = '${other[project]}'`;
          expect(await run({ sql, project }), from).toEqual([]);
        }
      }
    });

    /** @scenario "Organisations on one placement each read only their own rows through a local key map" */
    it("reads nothing with the third organization's hash, an unknown one or none", async () => {
      const foreign = await placement.hashOf(PROJECT_OUTSIDE);
      for (const sql of [TRACES, ANNOTATIONS]) {
        await expect(run({ sql, project: PROJECT_OUTSIDE, hash: foreign })).rejects.toMatchObject(
          UNCOVERED,
        );
        await expect(
          run({ sql, project: PROJECT_A, hash: UNMAPPED_KEY_HASH }),
        ).rejects.toMatchObject(UNCOVERED);
        const { executor } = await router.resolveRoute({ tenantIds: [PROJECT_A] });
        const bare = await executor.execute({ sql, tenantCapability: "", projectIds: [] });
        expect(bare.rows).toEqual([]);
      }
      expect(await projectsHeld()).not.toContain(PROJECT_OUTSIDE);
    });

    /** @scenario "Organisations on one placement each read only their own rows through a local key map" */
    it("refuses a run that names a project of the other organization beside its own", async () => {
      const { executor } = await router.resolveRoute({ tenantIds: [PROJECT_A, PROJECT_B] });
      const both = [await placement.hashOf(PROJECT_A), await placement.hashOf(PROJECT_B)].join(",");

      await expect(
        executor.execute({ sql: TRACES, tenantCapability: both, projectIds: [PROJECT_A] }),
      ).rejects.toMatchObject(UNCOVERED);
    });
  });

  describe("when a project was made after the upgrade", () => {
    /** @scenario "The first run of a new project copies its key row" */
    it("answers its first query, and holds one row for it", async () => {
      await makeProject("tenant-new");
      expect(await keyRowsOf("tenant-new")).toEqual([]);

      expect(await run({ sql: TRACES, project: "tenant-new" })).toEqual([
        { TenantId: "tenant-new" },
      ]);
      expect(await keyRowsOf("tenant-new")).toEqual([
        { KeyHash: await placement.hashOf("tenant-new") },
      ]);
    });

    /** @scenario "Processes that copy one project at the same time leave one row" */
    it("answers every one of ten processes, and holds one row for it", async () => {
      await makeProject("tenant-raced");
      const processes = Array.from({ length: 10 }, () => newProcess());

      const answers = await Promise.all(
        processes.map((through) => run({ sql: TRACES, project: "tenant-raced", through })),
      );

      expect(answers).toEqual(processes.map(() => [{ TenantId: "tenant-raced" }]));
      expect(await keyRowsOf("tenant-raced")).toHaveLength(1);
    });

    /** @scenario "A changed key replaces the old key row" */
    it("answers with a changed key, and reads nothing with the old one", async () => {
      await makeProject("tenant-rekeyed");
      const old = await placement.hashOf("tenant-rekeyed");
      await run({ sql: TRACES, project: "tenant-rekeyed" });
      await scope.applyAll([
        `UPDATE ${SCHEMA}."Project" SET "lwqlKey" = 'lwql-key-changed' WHERE id = 'tenant-rekeyed'`,
      ]);

      const through = newProcess();
      expect(await run({ sql: TRACES, project: "tenant-rekeyed", through })).toEqual([
        { TenantId: "tenant-rekeyed" },
      ]);
      expect(await keyRowsOf("tenant-rekeyed")).toEqual([
        { KeyHash: await placement.hashOf("tenant-rekeyed") },
      ]);
      await expect(
        run({ sql: TRACES, project: "tenant-rekeyed", hash: old, through }),
      ).rejects.toMatchObject(UNCOVERED);
      // The row policies alone, with no key-map check in the statement.
      const unchecked = newProcess("postgres");
      expect(
        await run({ sql: TRACES, project: "tenant-rekeyed", hash: old, through: unchecked }),
      ).toEqual([]);
    });
  });

  describe("when PostgreSQL refuses the server's login", () => {
    /** @scenario "A run over ClickHouse rows needs no PostgreSQL connection with a local key map" */
    it("still answers a query over ClickHouse rows, and refuses one over PostgreSQL's", async () => {
      await withoutLogin(async () => {
        expect(await run({ sql: TRACES, project: PROJECT_A })).toEqual([{ TenantId: PROJECT_A }]);
        await expect(run({ sql: ANNOTATIONS, project: PROJECT_A })).rejects.toMatchObject({
          code: "lwql_source_unavailable",
        });
      });
      expect(await run({ sql: ANNOTATIONS, project: PROJECT_A })).toEqual([
        { TenantId: PROJECT_A },
      ]);
    });

    /** @scenario "A copy that cannot read PostgreSQL refuses the run, never answers it empty" */
    it("refuses the first query of a new project, and answers it once the login works", async () => {
      await makeProject("tenant-unlucky");
      await withoutLogin(async () => {
        await expect(run({ sql: TRACES, project: "tenant-unlucky" })).rejects.toMatchObject(
          UNCOVERED,
        );
      });
      expect(await run({ sql: TRACES, project: "tenant-unlucky", through: newProcess() })).toEqual([
        { TenantId: "tenant-unlucky" },
      ]);
    });

    /** @scenario "Every upgrade removes the key rows of projects that are gone" */
    it("removes no key row in an upgrade that cannot read PostgreSQL", async () => {
      const before = await projectsHeld();

      await withoutLogin(() =>
        expect(converge()).rejects.toThrow("login of the managed server is refused"),
      );

      expect(await projectsHeld()).toEqual(before);
      expect(await run({ sql: TRACES, project: PROJECT_A })).toEqual([{ TenantId: PROJECT_A }]);
    });
  });

  describe("when the upgrade runs after a project was archived and an organization left", () => {
    /** @scenario "Every upgrade removes the key rows of projects that are gone" */
    it("removes their rows and no other, and takes them back when they return", async () => {
      await makeProject("tenant-archived");
      await run({ sql: TRACES, project: "tenant-archived" });
      const before = await projectsHeld();
      expect(before).toEqual(expect.arrayContaining(["tenant-archived", PROJECT_A, PROJECT_B]));
      await scope.applyAll([
        `UPDATE ${SCHEMA}."Project" SET "archivedAt" = now() WHERE id = 'tenant-archived'`,
        `UPDATE ${SCHEMA}."Organization" SET "privateClickHouseLabel" = NULL WHERE id = '${ORG_B}'`,
      ]);

      await converge();

      const gone = ["tenant-archived", PROJECT_B];
      expect(await projectsHeld()).toEqual(before.filter((id) => !gone.includes(id)));
      expect(await run({ sql: TRACES, project: PROJECT_A })).toEqual([{ TenantId: PROJECT_A }]);
      const through = newProcess();
      await expect(run({ sql: TRACES, project: PROJECT_B, through })).rejects.toMatchObject(
        UNCOVERED,
      );

      await setPlacement({ harness: scope, organizationIds: [ORG_B], placementId: PLACEMENT });
      expect(await run({ sql: TRACES, project: PROJECT_B, through: newProcess() })).toEqual([
        { TenantId: PROJECT_B },
      ]);
    });
  });

  describe("when the server changes back to the PostgreSQL key map", () => {
    /** @scenario "A local key map changes back to the PostgreSQL one" */
    it("reads each member's own rows, and nothing with a row left in the local key map", async () => {
      const stray = "ab".repeat(32);
      await clickHouse.applyAsAdmin([
        `INSERT INTO ${database}.${LWQL_LOCAL_KEY_MAP_TABLE} VALUES ('${stray}', 'tenant-stray', now64(6))`,
      ]);

      await converge("postgres");

      const through = newProcess("postgres");
      for (const project of [PROJECT_A, PROJECT_B]) {
        for (const sql of [TRACES, ANNOTATIONS]) {
          expect(await run({ sql, project, through })).toEqual([{ TenantId: project }]);
        }
      }
      expect(await run({ sql: TRACES, project: PROJECT_A, hash: stray, through })).toEqual([]);
    });
  });
});
