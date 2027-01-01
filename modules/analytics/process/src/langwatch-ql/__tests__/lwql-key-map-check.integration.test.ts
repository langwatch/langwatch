/**
 * The key-map check through the real executor on a real ClickHouse: the WP0 spikes S1 and S2
 * (Laze wiki engineering/hybrid-key-map-spikes) ported to the shipped statement and profile. A
 * pushed server's MergeTree key map holds organisation-bound hashes; no PostgreSQL is reachable.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import type { LangWatchQLPass } from "@langwatch/analytics-contract";
import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import type { TenantRoute } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { projectOverMemory } from "@langwatch/project-process/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createLangWatchQLService,
  EVERY_CATALOGUE_PERMISSION,
} from "../../app/__tests__/analytics.fixture.ts";
import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import type {
  LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { MemoryLangWatchQLAccessModelAnswerRepository } from "../../repositories/memory/memory.langwatch-ql-access-model-answer.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import {
  MEMORY_SHARED_ORIGIN,
  MemoryLangWatchQLPlacementRepository,
} from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { langWatchQLPassSql } from "../../rules/langwatch-ql-pass-sql.rules.ts";
import { withTenantCapability } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import type { LwqlKeyMapModeResult } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { privateReaderNameOf } from "../../rules/lwql-private-reader.rules.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { LwqlRoutedPushTargetsService } from "../../services/langwatch-ql-key-map-push-targets.service.ts";
import { LwqlKeyMapPushService } from "../../services/langwatch-ql-key-map-push.service.ts";
import { LangWatchQLPlacementGateService } from "../../services/langwatch-ql-placement-gate.service.ts";
import { LangWatchQLPrivateAccessModelProbeService } from "../../services/langwatch-ql-private-access-model-probe.service.ts";
import { LWQL_CLICKHOUSE_TEST_IMAGE } from "./lwql-clickhouse-harness.ts";

const accessModel = LangWatchQLAccessModelService.create();
const capability = LangWatchQLCapabilityService.create();

const TENANT_SETTING = LWQL_CONNECTION_DEFAULTS.tenantSetting;
const READER_PASSWORD = "lwql-key-map-check-reader-password";
const ORG = "org-pushed";
const OTHER_ORG = "org-other";

/** Message A (plan §2.5), as the spec fixes it. */
const MESSAGE_A =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover " +
  "every project in the query, or holds a row that conflicts with it. If this persists, contact " +
  "LangWatch support.";

/** Room for the 300,000-row stream, which the shipped result cap would refuse on its own. */
const WIDE_LIMITS: LangWatchQLResourceLimits = {
  ...DEFAULT_LWQL_RESOURCE_LIMITS,
  maxResultRows: 1_000_000,
  maxResultBytes: 1_000_000_000,
};

type Project = { readonly id: string; readonly lwqlKey: string };
const project = (id: string): Project => ({ id: `project-${id}`, lwqlKey: `lwql-key-${id}` });

const A = project("a");
const B = project("b");
const MISSING = project("missing");
const CONFLICT = project("conflict");
const EMPTY = project("empty");
const OUTSIDE = project("outside");
const VICTIM = project("victim");
const TWIN_1 = project("twin-1");
const TWIN_2 = project("twin-2");
const BIG = project("big");

const boundHash = (organizationId: string, of: Project) =>
  capability.organisationBoundCapability({ organizationId, secret: of.lwqlKey });

/** One server's admin, the reader's origin, and the database both live in. */
interface Server {
  readonly admin: ClickHouseClient;
  readonly origin: string;
  readonly database: string;
}

interface Reader {
  readonly user: string;
  /** The login's password; the suite's shared one where absent. */
  readonly password?: string;
  readonly limits: LangWatchQLResourceLimits;
}

const readerNames = ({ database, user }: { database: string; user: string }): LangWatchQLNames => ({
  database,
  restrictedUser: user,
  settingsProfile: `${user}_profile`,
  keyMapTable: LWQL_PROJECT_KEYS_VIEW,
  tenantSetting: TENANT_SETTING,
});

/**
 * The traces table, the key map and each reader on one server, from the shipped access-model
 * statements: the profile, the user, the grants, the tenant predicate, the key map's self-filter.
 */
async function provision({
  server,
  readers,
  keyMapStatement,
}: {
  server: Server;
  readers: readonly Reader[];
  keyMapStatement?: string;
}): Promise<void> {
  const { admin, database } = server;
  const names = readerNames({ database, user: readers[0]!.user });
  const users = readers.map((reader) => reader.user).join(", ");
  const statements = [
    `DROP TABLE IF EXISTS ${database}.traces SYNC`,
    `DROP TABLE IF EXISTS ${database}.${LWQL_PROJECT_KEYS_VIEW} SYNC`,
    `CREATE TABLE ${database}.traces (TenantId String, TraceId String, Cost Float64) ` +
      "ENGINE = MergeTree ORDER BY (TenantId, TraceId)",
    keyMapStatement ?? accessModel.keyMapTableStatement({ names }),
    ...readers.flatMap((reader) => {
      const own = readerNames({ database, user: reader.user });
      return [
        accessModel.settingsProfileStatement({ names: own, limits: reader.limits }),
        accessModel.restrictedUserStatement({
          names: own,
          password: reader.password ?? READER_PASSWORD,
        }),
        accessModel.grantStatement({ names: own, table: "traces" }),
        accessModel.grantStatement({ names: own, table: LWQL_PROJECT_KEYS_VIEW }),
      ];
    }),
    `CREATE ROW POLICY OR REPLACE ${accessModel.rowPolicyName("traces")} ON ${database}.traces ` +
      `USING ${accessModel.tenantPredicate({ names, tenantColumn: "TenantId" })} TO ${users}`,
    `CREATE ROW POLICY OR REPLACE ${accessModel.keyMapPolicyName(LWQL_PROJECT_KEYS_VIEW)} ` +
      `ON ${database}.${LWQL_PROJECT_KEYS_VIEW} USING ${accessModel.keyMapSelfFilter(names)} ` +
      `TO ${users}`,
  ];
  for (const query of statements) await admin.command({ query });
}

async function seedTraces({
  server,
  of,
  rows,
  costModulo = 7,
}: {
  server: Server;
  of: Project;
  rows: number;
  costModulo?: number;
}): Promise<void> {
  const prefix = of.id.replace("project-", "");
  await server.admin.command({
    query:
      `INSERT INTO ${server.database}.traces SELECT '${of.id}', ` +
      `concat('${prefix}-', toString(number)), number % ${costModulo} FROM numbers(${rows})`,
  });
}

async function seedKeyRows({
  server,
  rows,
}: {
  server: Server;
  rows: readonly { KeyHash: string; TenantId: string }[];
}): Promise<void> {
  await server.admin.insert({
    table: `${server.database}.${LWQL_PROJECT_KEYS_VIEW}`,
    format: "JSONEachRow",
    values: [...rows],
  });
}

function serverOf(endpoint: { url: string; database: string }): Server {
  const url = new URL(endpoint.url);
  return {
    admin: createClient({ url: endpoint.url }),
    origin: `${url.protocol}//${url.host}`,
    database: endpoint.database,
  };
}

function executorFor({
  server,
  user,
  target = "private",
}: {
  server: Server;
  user: string;
  target?: "shared" | "private";
}): LangWatchQLExecutorRepository {
  return ClickHouseLangWatchQLExecutorRepository.create({
    connection: {
      url: server.origin,
      username: user,
      password: READER_PASSWORD,
      database: server.database,
      tenantSetting: TENANT_SETTING,
    },
    target,
  });
}

/** A run over `projects` as the routed executor sends it on a pushed placement, or unguarded. */
function run({
  executor,
  projects,
  sql,
  parameters,
  guarded = true,
  organizationId = ORG,
}: {
  executor: LangWatchQLExecutorRepository;
  projects: readonly Project[];
  sql: string;
  parameters?: Readonly<Record<string, unknown>>;
  guarded?: boolean;
  organizationId?: string;
}): Promise<LangWatchQLExecutionResult> {
  const projectIds = projects.map((each) => each.id);
  return executor.execute({
    sql,
    tenantCapability: capability.tenantCapabilitySet({
      secrets: projects.map((each) => each.lwqlKey),
      domain: { kind: "organisation", organizationId },
    }),
    projectIds,
    ...(parameters ? { parameters } : {}),
    ...(guarded ? { keyMapGuard: { projectIds } } : {}),
  });
}

async function refusalOf(
  result: Promise<unknown>,
): Promise<{ code?: string; message?: string } | null> {
  return result.then(
    () => null,
    (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }),
  );
}

const tenantsIn = (result: LangWatchQLExecutionResult) =>
  [...new Set(result.rows.map((row) => String(row.TenantId)))].toSorted((a, b) =>
    a.localeCompare(b),
  );

type Closer = () => Promise<unknown>;

/** Runs a fixture's closers newest first, every one even when another fails or setup stopped. */
async function closeAll(closers: readonly Closer[]): Promise<void> {
  const failures: unknown[] = [];
  for (const close of closers.toReversed()) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "fixture teardown failed");
}

describe("given a pushed organisation's own ClickHouse with no path to PostgreSQL", () => {
  const closers: Closer[] = [];
  let pushed: Server;
  let reader: LangWatchQLExecutorRepository;
  let singleThreadReader: LangWatchQLExecutorRepository;
  let wideReader: LangWatchQLExecutorRepository;
  let wideUser: string;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "lwql-key-map-check",
      names: ["pushed"],
      environment: process.env,
      image: LWQL_CLICKHOUSE_TEST_IMAGE,
    });
    if (!endpoint) throw new Error("no ClickHouse endpoint was provisioned");
    pushed = serverOf(endpoint);
    closers.push(() => pushed.admin.close());
    const user = (suffix: string) => `${pushed.database}_${suffix}`;
    wideUser = user("wide");
    await provision({
      server: pushed,
      readers: [
        { user: user("r4"), limits: DEFAULT_LWQL_RESOURCE_LIMITS },
        { user: user("r1"), limits: { ...DEFAULT_LWQL_RESOURCE_LIMITS, maxThreads: 1 } },
        { user: wideUser, limits: WIDE_LIMITS },
      ],
    });
    await seedTraces({ server: pushed, of: A, rows: 4_000, costModulo: 7 });
    await seedTraces({ server: pushed, of: B, rows: 4_000, costModulo: 5 });
    for (const of of [MISSING, CONFLICT, VICTIM, TWIN_1, TWIN_2]) {
      await seedTraces({ server: pushed, of, rows: 3 });
    }
    await seedTraces({ server: pushed, of: BIG, rows: 300_000 });
    const keyRow = (of: Project, tenant: Project | string = of) => ({
      KeyHash: boundHash(ORG, of),
      TenantId: typeof tenant === "string" ? tenant : tenant.id,
    });
    await seedKeyRows({
      server: pushed,
      rows: [
        keyRow(A),
        keyRow(B),
        keyRow(BIG),
        // A hash bound to two tenants.
        keyRow(CONFLICT),
        keyRow(CONFLICT, "project-elsewhere"),
        // A hash mapped to a project outside the run.
        keyRow(OUTSIDE, VICTIM),
        // Two hashes mapped to one project.
        keyRow(TWIN_1),
        keyRow(TWIN_2, TWIN_1),
      ],
    });
    reader = executorFor({ server: pushed, user: user("r4") });
    singleThreadReader = executorFor({ server: pushed, user: user("r1") });
    wideReader = executorFor({ server: pushed, user: wideUser });
    closers.push(
      () => reader.close(),
      () => singleThreadReader.close(),
      () => wideReader.close(),
    );
  }, 300_000);

  afterAll(() => closeAll(closers));

  describe("when covered runs with a total outer ORDER BY run with and without the check", () => {
    const page = langWatchQLPassSql({
      sql: "SELECT TraceId, Cost FROM traces",
      pass: { kind: "page", traceIds: ["a-1", "b-2", "a-3", "b-4000"] },
    });
    const STATEMENTS: readonly {
      shape: string;
      sql: string;
      parameters?: Record<string, unknown>;
    }[] = [
      {
        shape: "LIMIT",
        sql: "SELECT TenantId, TraceId, Cost FROM traces ORDER BY Cost DESC, TraceId LIMIT 500",
      },
      {
        shape: "WITH",
        sql:
          "WITH 2 AS factor SELECT TraceId, Cost * factor AS doubled FROM traces " +
          "ORDER BY doubled DESC, TraceId",
      },
      {
        shape: "GROUP BY",
        sql:
          "SELECT TenantId, count() AS n, sum(Cost) AS total FROM traces " +
          "GROUP BY TenantId ORDER BY TenantId",
      },
      {
        shape: "WITH TOTALS",
        sql:
          "SELECT TenantId, count() AS n FROM traces GROUP BY TenantId WITH TOTALS " +
          "ORDER BY TenantId",
      },
      {
        shape: "duplicate column names",
        sql: "SELECT TenantId, TenantId, TraceId FROM traces ORDER BY TraceId",
      },
      {
        shape: "UNION ALL under an outer ORDER BY",
        sql:
          "SELECT TraceId, Cost FROM (" +
          `SELECT TraceId, Cost FROM traces WHERE TenantId = '${A.id}' UNION ALL ` +
          `SELECT TraceId, Cost FROM traces WHERE TenantId = '${B.id}'` +
          ") ORDER BY Cost DESC, TraceId",
      },
      { shape: "the pass wrapper", sql: page.sql, parameters: { ...page.parameters } },
    ];

    for (const threads of [1, 4] as const) {
      for (const { shape, sql, parameters } of STATEMENTS) {
        /** @scenario "The key-map check keeps a run's rows and their order under a total ORDER BY" */
        it(`returns byte-identical output for ${shape} at max_threads ${threads}`, async () => {
          const executor = threads === 1 ? singleThreadReader : reader;
          const input = { executor, projects: [A, B], sql, ...(parameters ? { parameters } : {}) };

          const guarded = await run(input);
          const unguarded = await run({ ...input, guarded: false });

          expect(guarded.rows.length).toBeGreaterThan(0);
          expect(JSON.stringify({ columns: guarded.columns, rows: guarded.rows })).toBe(
            JSON.stringify({ columns: unguarded.columns, rows: unguarded.rows }),
          );
        });
      }
    }
  });

  describe("when a result column is named like the subquery a wrapper reads", () => {
    const VALUES = [
      ["text", "'x'", "x"],
      ["a number", "toUInt8(7)", 7],
      ["a list", "[1, 2]", [1, 2]],
      ["a map", "map('a', 'b')", { a: "b" }],
      [
        "a tuple with a TraceId field",
        "CAST(tuple('z'), 'Tuple(TraceId String)')",
        { TraceId: "z" },
      ],
    ] as const;
    const statement = (value: string) =>
      `SELECT TraceId, toDateTime('2026-12-01 00:00:00') AS OccurredAt, OccurredAt AS lwql_row_time, ${[
        "q",
        "k",
        "n",
        "t",
        "c",
        "lwql_g",
      ]
        .map((name) => `${value} AS ${name}`)
        .join(", ")} FROM traces WHERE TraceId IN ('a-1', 'a-2')`;
    const read = async ({ sql, parameters = {} }: { sql: string; parameters?: object }) => {
      const input = { executor: reader, projects: [A], sql, parameters: { ...parameters } };
      const { rows } = await run(input);
      return rows;
    };

    describe.each(VALUES)("when it holds %s", (_, value, expected) => {
      /** @scenario "A result column may carry any name, a wrapper's own included" */
      it("returns it under each name beside the other columns", async () => {
        const rows = await read({ sql: `${statement(value)} ORDER BY traces.TraceId` });

        expect(rows.map((row) => row.TraceId)).toEqual(["a-1", "a-2"]);
        for (const row of rows) {
          expect(row).toMatchObject({
            q: expected,
            k: expected,
            n: expected,
            t: expected,
            c: expected,
            lwql_g: expected,
          });
        }
      });

      /** @scenario "A result column may carry any name, a wrapper's own included" */
      it("finds the same traces in every pass", async () => {
        const sql = statement(value);
        const keys = { kind: "keys", limit: 10 } as const;
        const passes: readonly LangWatchQLPass[] = [
          { ...keys, keyColumns: [] },
          { ...keys, keyColumns: ["OccurredAt"] },
          { ...keys, keyColumns: ["OccurredAt"], after: { traceId: "a-0", spanId: null } },
          { kind: "sample", keyColumns: ["OccurredAt"], limit: 10, buckets: 1 },
          { kind: "newest", limit: 10 },
          { kind: "page", traceIds: ["a-1", "a-2"] },
        ];

        for (const pass of passes) {
          const rows = await read(langWatchQLPassSql({ sql, pass }));
          expect(new Set(rows.map((row) => row.TraceId)), pass.kind).toEqual(
            new Set(["a-1", "a-2"]),
          );
        }
        const [count] = await read(langWatchQLPassSql({ sql, pass: { kind: "count", limit: 10 } }));
        expect(Number(count?.total)).toBe(2);
      });
    });
  });

  describe("when a run lists the trace rows of a project the row policy then filters out", () => {
    for (const [why, of] of [
      ["whose key row is missing", MISSING],
      ["whose hash is also bound to another tenant", CONFLICT],
    ] as const) {
      /** @scenario "A run whose rows the row policy filters out entirely is refused, never answered empty" */
      it(`refuses lwql_unavailable with message A for a project ${why}`, async () => {
        const sql = `SELECT TraceId FROM traces WHERE TenantId = '${of.id}' ORDER BY TraceId`;

        const unguarded = await run({ executor: reader, projects: [of], sql, guarded: false });
        const refusal = await refusalOf(run({ executor: reader, projects: [of], sql }));

        // The empty dashboard the check exists to stop: the same run, unguarded, answers nothing.
        expect(unguarded.rows).toEqual([]);
        expect(refusal?.code).toBe("lwql_unavailable");
        expect(refusal?.message).toContain(MESSAGE_A);
      });
    }
  });

  describe("when an uncovered run would be empty anyway", () => {
    /** @scenario "An uncovered run that would be empty anyway is refused" */
    it("refuses lwql_unavailable for a project with no key row and no traces", async () => {
      const refusal = await refusalOf(
        run({ executor: reader, projects: [EMPTY], sql: "SELECT TraceId FROM traces" }),
      );

      expect(refusal?.code).toBe("lwql_unavailable");
    });

    /** @scenario "An uncovered run that would be empty anyway is refused" */
    it("still reads zero rows, unrefused, under an empty capability", async () => {
      const result = await run({
        executor: reader,
        projects: [],
        sql: "SELECT TraceId FROM traces",
      });

      expect(result.rows).toEqual([]);
    });
  });

  describe("when an uncovered run's statement would stream 300,000 rows", () => {
    /** @scenario "The key-map check throws before any row streams" */
    it("hands the caller no data row before the refusal", async () => {
      const projects = [BIG, MISSING];
      const projectIds = projects.map((each) => each.id);
      const tenantCapability = capability.tenantCapabilitySet({
        secrets: projects.map((each) => each.lwqlKey),
        domain: { kind: "organisation", organizationId: ORG },
      });
      const statement = withTenantCapability({
        sql: "SELECT TraceId, Cost FROM traces",
        setting: TENANT_SETTING,
        capability: tenantCapability,
        projectIds,
        keyMapGuard: { database: pushed.database, projectIds },
      });
      const client = createClient({
        url: pushed.origin,
        username: wideUser,
        password: READER_PASSWORD,
        database: pushed.database,
        log: { level: ClickHouseLogLevel.OFF },
      });
      let received = 0;
      let failure: unknown = null;
      try {
        const resultSet = await client.query({
          query: statement.sql,
          query_params: { ...statement.parameters },
          format: "JSONEachRow",
        });
        for await (const rows of resultSet.stream()) received += rows.length;
      } catch (error) {
        failure = error;
      } finally {
        await client.close();
      }

      // Refused before the headers or mid-stream, the refusal is the check's and no row came first.
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain("lwql_key_map_incomplete");
      expect(received).toBe(0);
      const refusal = await refusalOf(
        run({ executor: wideReader, projects, sql: "SELECT TraceId, Cost FROM traces" }),
      );
      expect(refusal?.code).toBe("lwql_unavailable");
    });
  });

  describe("when an aggregate run covers a project the push never reached, or stopped before", () => {
    const AGGREGATE =
      "SELECT TenantId, count() AS n FROM traces GROUP BY TenantId ORDER BY TenantId";

    /** @scenario "A run whose key map is missing or partial is refused, never answered empty" */
    it("refuses a project never pushed with message A and returns no rows", async () => {
      const refusal = await refusalOf(
        run({ executor: reader, projects: [MISSING], sql: "SELECT count() AS n FROM traces" }),
      );

      expect(refusal?.code).toBe("lwql_unavailable");
      expect(refusal?.message).toContain(MESSAGE_A);
    });

    /** @scenario "A run whose key map is missing or partial is refused, never answered empty" */
    it("refuses an organisation pushed halfway, which unguarded silently drops a project", async () => {
      const projects = [A, B, MISSING];

      const unguarded = await run({ executor: reader, projects, sql: AGGREGATE, guarded: false });
      const refusal = await refusalOf(run({ executor: reader, projects, sql: AGGREGATE }));

      expect(tenantsIn(unguarded)).toEqual([A.id, B.id]);
      expect(refusal?.code).toBe("lwql_unavailable");
      expect(refusal?.message).toContain(MESSAGE_A);
    });
  });

  describe("when the key map is tampered with", () => {
    const BY_TENANT = "SELECT TenantId, count() AS n FROM traces GROUP BY TenantId";

    /** @scenario "A tampered key map is refused, never widened" */
    it("refuses a run whose hash is also mapped to a second tenant", async () => {
      expect(
        (await refusalOf(run({ executor: reader, projects: [CONFLICT], sql: BY_TENANT })))?.code,
      ).toBe("lwql_unavailable");
    });

    /** @scenario "A tampered key map is refused, never widened" */
    it("refuses a run whose hash is mapped to a project outside it, which unguarded reads", async () => {
      const unguarded = await run({
        executor: reader,
        projects: [OUTSIDE],
        sql: BY_TENANT,
        guarded: false,
      });
      const refusal = await refusalOf(
        run({ executor: reader, projects: [OUTSIDE], sql: BY_TENANT }),
      );

      // Unguarded, the tampered row widens the run to the victim's rows; the check refuses it.
      expect(tenantsIn(unguarded)).toEqual([VICTIM.id]);
      expect(refusal?.code).toBe("lwql_unavailable");
    });

    /** @scenario "A tampered key map is refused, never widened" */
    it("refuses a run whose two hashes map to one project", async () => {
      expect(
        (await refusalOf(run({ executor: reader, projects: [TWIN_1, TWIN_2], sql: BY_TENANT })))
          ?.code,
      ).toBe("lwql_unavailable");
    });
  });
});

describe("given an organisation-bound hash on servers whose key map was not pushed for it", () => {
  const closers: Closer[] = [];
  let sharedReader: LangWatchQLExecutorRepository;
  let otherReader: LangWatchQLExecutorRepository;

  beforeAll(async () => {
    const endpoints = await startTestClickHouseEndpoints({
      suite: "lwql-key-map-check",
      names: ["shared", "other"],
      environment: process.env,
      image: LWQL_CLICKHOUSE_TEST_IMAGE,
    });
    const [shared, other] = endpoints.map(serverOf);
    if (!shared || !other) throw new Error("no ClickHouse endpoints were provisioned");
    closers.push(
      () => shared.admin.close(),
      () => other.admin.close(),
    );
    for (const server of [shared, other]) {
      await provision({
        server,
        readers: [{ user: `${server.database}_reader`, limits: DEFAULT_LWQL_RESOURCE_LIMITS }],
      });
      await seedTraces({ server, of: A, rows: 3 });
    }
    // The shared server's map holds the plain hash; the other organisation's, its own binding.
    await seedKeyRows({
      server: shared,
      rows: [{ KeyHash: capability.tenantCapability({ secret: A.lwqlKey }), TenantId: A.id }],
    });
    await seedKeyRows({
      server: other,
      rows: [
        { KeyHash: capability.tenantCapability({ secret: A.lwqlKey }), TenantId: A.id },
        { KeyHash: boundHash(OTHER_ORG, A), TenantId: A.id },
      ],
    });
    sharedReader = executorFor({
      server: shared,
      user: `${shared.database}_reader`,
      target: "shared",
    });
    otherReader = executorFor({ server: other, user: `${other.database}_reader` });
    closers.push(
      () => sharedReader.close(),
      () => otherReader.close(),
    );
  }, 300_000);

  afterAll(() => closeAll(closers));

  const SQL = "SELECT TraceId FROM traces";

  /** @scenario "An organisation-bound hash reads nothing on the shared server or another organisation's server" */
  it("reads zero rows as the shared restricted user, where the plain hash reads the project", async () => {
    const plain = await sharedReader.execute({
      sql: SQL,
      tenantCapability: capability.tenantCapability({ secret: A.lwqlKey }),
      projectIds: [A.id],
    });
    const bound = await run({ executor: sharedReader, projects: [A], sql: SQL, guarded: false });

    expect(plain.rows).toHaveLength(3);
    expect(bound.rows).toEqual([]);
  });

  /** @scenario "An organisation-bound hash reads nothing on the shared server or another organisation's server" */
  it("reads zero rows as a second organisation's reader, where that organisation's hash reads it", async () => {
    const theirs = await run({
      executor: otherReader,
      projects: [A],
      sql: SQL,
      guarded: false,
      organizationId: OTHER_ORG,
    });
    const ours = await run({ executor: otherReader, projects: [A], sql: SQL, guarded: false });

    expect(theirs.rows).toHaveLength(3);
    expect(ours.rows).toEqual([]);
  });
});

/**
 * S2 needs two replicas of one shard over Keeper, which a single test server is not: comma-joined
 * admin URLs of r1 and r2 in LWQL_TEST_CLICKHOUSE_REPLICA_URLS turn it on (user-space binaries).
 */
const replicaUrls = (process.env.LWQL_TEST_CLICKHOUSE_REPLICA_URLS ?? "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => url !== "");

describe.runIf(replicaUrls.length === 2)(
  "given two replicas of a pushed server, with fetches stopped on one",
  () => {
    const D = project("d");
    const database = `test_lwql_key_map_replicas_${process.pid}`;
    const keeperPath = `/lwql-test/${database}-${Date.now()}/${LWQL_PROJECT_KEYS_VIEW}`;
    const closers: Closer[] = [];
    const servers: Server[] = [];
    const readers: LangWatchQLExecutorRepository[] = [];
    const user = `${database}_reader`;
    const COUNTS = "SELECT TenantId, count() AS n FROM traces GROUP BY TenantId ORDER BY TenantId";

    beforeAll(async () => {
      for (const [index, url] of replicaUrls.entries()) {
        const server = serverOf({ url, database });
        servers.push(server);
        // Newest first: the database is dropped before its admin closes.
        closers.push(
          () => server.admin.close(),
          () => server.admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` }),
        );
        await server.admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
        await provision({
          server,
          readers: [{ user, limits: DEFAULT_LWQL_RESOURCE_LIMITS }],
          keyMapStatement:
            `CREATE TABLE ${database}.${LWQL_PROJECT_KEYS_VIEW} (KeyHash String, TenantId String) ` +
            `ENGINE = ReplicatedMergeTree('${keeperPath}', 'r${index + 1}') ORDER BY KeyHash`,
        });
        await seedTraces({ server, of: A, rows: 5 });
        await seedTraces({ server, of: D, rows: 2 });
        const reader = executorFor({ server, user });
        readers.push(reader);
        closers.push(() => reader.close());
      }
      const [r1, r2] = servers;
      await seedKeyRows({ server: r1!, rows: [{ KeyHash: boundHash(ORG, A), TenantId: A.id }] });
      await r2!.admin.command({
        query: `SYSTEM SYNC REPLICA ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      });
      await r2!.admin.command({
        query: `SYSTEM STOP FETCHES ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      });
      await seedKeyRows({ server: r1!, rows: [{ KeyHash: boundHash(ORG, D), TenantId: D.id }] });
    }, 300_000);

    afterAll(() => closeAll(closers));

    /** @scenario "The key-map check reads the key map of the replica that answers" */
    it("refuses on the lagging replica and answers on the up-to-date one", async () => {
      const [r1, r2] = readers;

      const answered = await run({ executor: r1!, projects: [A, D], sql: COUNTS });
      const refusal = await refusalOf(run({ executor: r2!, projects: [A, D], sql: COUNTS }));

      expect(tenantsIn(answered)).toEqual([A.id, D.id]);
      expect(refusal?.code).toBe("lwql_unavailable");
    });

    /** @scenario "The key-map check reads the key map of the replica that answers" */
    it("answers on the lagging replica once its fetches catch up", async () => {
      const [, r2Server] = servers;
      await r2Server!.admin.command({
        query: `SYSTEM START FETCHES ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      });
      await r2Server!.admin.command({
        query: `SYSTEM SYNC REPLICA ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      });

      const answered = await run({ executor: readers[1]!, projects: [A, D], sql: COUNTS });

      expect(tenantsIn(answered)).toEqual([A.id, D.id]);
    });
  },
);

const PUSHED_MODE: LwqlKeyMapModeResult = { kind: "mode", mode: "pushed" };
const POSTGRES_MODE: LwqlKeyMapModeResult = { kind: "mode", mode: "postgres" };
const COUNT_TRACES = "SELECT count() AS n FROM traces";

/** The organisation's reader as production names it, on a server with its own password for it. */
const privateReaderOn = ({
  organizationId,
  password,
}: {
  organizationId: string;
  password: string;
}) =>
  ({
    user: privateReaderNameOf({ organizationId }).username,
    password,
    limits: DEFAULT_LWQL_RESOURCE_LIMITS,
  }) as const;

/** The real routed executor, aimed at one server as an organisation's private route. */
function routerTo({
  server,
  organizationId,
  readerPassword,
  mode,
}: {
  server: Server;
  organizationId: string;
  readerPassword: string;
  mode?: (input: { organizationId: string }) => LwqlKeyMapModeResult;
}) {
  const url = new URL(server.origin);
  url.username = "route";
  url.password = "route";
  url.pathname = `/${server.database}`;
  return RoutedLangWatchQLExecutorRepository.create({
    privateReader: (input) => ({ ...privateReaderNameOf(input), password: readerPassword }),
    connection: {
      url: server.origin,
      username: "langwatch_lwql",
      password: "unused-shared-password",
      database: server.database,
      tenantSetting: TENANT_SETTING,
    },
    route: () =>
      Promise.resolve<TenantRoute>({ kind: "private", organizationId, url: url.toString() }),
    createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    ...(mode ? { keyMapModeOf: mode } : {}),
  });
}

/**
 * The real service behind the real gate and probe, over one private server. The placement names
 * the organisation; asked about any other, the mode refuses and the project module holds nothing.
 */
async function gatedServiceOver({
  server,
  organizationId,
  readerPassword,
  mode,
}: {
  server: Server;
  organizationId: string;
  readerPassword: string;
  mode: () => LwqlKeyMapModeResult;
}) {
  const modeOf = ({ organizationId: asked }: { organizationId: string }) => {
    if (asked !== organizationId) throw new Error(`mode asked for ${asked}, not ${organizationId}`);
    return mode();
  };
  const router = routerTo({ server, organizationId, readerPassword, mode: modeOf });
  const { projects } = await projectOverMemory({ projects: [{ ...A, organizationId }] });
  const service = createLangWatchQLService({
    executor: router,
    database: server.database,
    placement: LangWatchQLPlacementGateService.create({
      placement: MemoryLangWatchQLPlacementRepository.create({
        routedTenants: [A.id],
        organizationId,
      }),
      target: { configured: true, origin: MEMORY_SHARED_ORIGIN },
      accessModel: { configured: true, probeOwner: () => Promise.resolve("sql_store") },
      privateAccessModel: LangWatchQLPrivateAccessModelProbeService.create({
        router,
        keyMapModeOf: modeOf,
        projects,
      }),
      answers: MemoryLangWatchQLAccessModelAnswerRepository.create(),
      conflicts: MemoryLwqlKeyMapConflictRepository.create(),
      keyMapModeOf: modeOf,
    }),
  });
  const countA = () =>
    service.execute({
      project: A,
      protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
      sql: COUNT_TRACES,
    });
  return { service, router, countA };
}

describe("given a pushed organisation whose own server has no path to PostgreSQL", () => {
  const ORG_DASH = "org-dashboards";
  const PASSWORD = "lwql-dashboards-reader-password-0123456789";
  const closers: Closer[] = [];
  let shared: Server;
  let own: Server;
  let router: ReturnType<typeof routerTo>;

  beforeAll(async () => {
    const [sharedEndpoint, ownEndpoint] = await startTestClickHouseEndpoints({
      suite: "lwql-pushed-dashboards",
      names: ["shared", "own"],
      environment: process.env,
      image: LWQL_CLICKHOUSE_TEST_IMAGE,
    });
    if (!sharedEndpoint || !ownEndpoint)
      throw new Error("no ClickHouse endpoints were provisioned");
    shared = serverOf(sharedEndpoint);
    closers.push(() => shared.admin.close());
    own = serverOf(ownEndpoint);
    closers.push(() => own.admin.close());
    for (const server of [shared, own]) {
      await provision({
        server,
        readers: [privateReaderOn({ organizationId: ORG_DASH, password: PASSWORD })],
      });
    }
    // Different counts, so a read from the wrong server cannot pass for the right one.
    await seedTraces({ server: shared, of: A, rows: 3 });
    await seedTraces({ server: own, of: A, rows: 5 });
    await seedKeyRows({ server: own, rows: [{ KeyHash: boundHash(ORG_DASH, A), TenantId: A.id }] });
    router = routerTo({
      server: own,
      organizationId: ORG_DASH,
      readerPassword: PASSWORD,
      mode: () => PUSHED_MODE,
    });
    closers.push(() => router.close());
  }, 300_000);

  afterAll(() => closeAll(closers));

  describe("when a member opens a dashboard over traces", () => {
    /** @scenario "A pushed organisation's dashboards answer from its own server" */
    it("shows that organisation's rows from its own server and nothing from the shared one", async () => {
      const service = createLangWatchQLService({ executor: router, database: shared.database });

      const result = await service.execute({
        project: A,
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: COUNT_TRACES,
      });

      expect(result.rows.map((row) => Number(row.n))).toEqual([5]);
    });
  });
});

describe("given a customer-run server holding a pushed key map, on a release that reads the mode", () => {
  const ORG_SWITCH = "org-switched-back";
  const PASSWORD = "lwql-switch-reader-password-0123456789ab";
  const closers: Closer[] = [];
  let server: Server;
  let current: LwqlKeyMapModeResult = PUSHED_MODE;
  let gated: Awaited<ReturnType<typeof gatedServiceOver>>;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "lwql-pushed-switch-back",
      names: ["own"],
      environment: process.env,
      image: LWQL_CLICKHOUSE_TEST_IMAGE,
    });
    if (!endpoint) throw new Error("no ClickHouse endpoint was provisioned");
    server = serverOf(endpoint);
    closers.push(() => server.admin.close());
    await provision({
      server,
      readers: [privateReaderOn({ organizationId: ORG_SWITCH, password: PASSWORD })],
    });
    await seedTraces({ server, of: A, rows: 5 });
    await seedKeyRows({ server, rows: [{ KeyHash: boundHash(ORG_SWITCH, A), TenantId: A.id }] });
    gated = await gatedServiceOver({
      server,
      organizationId: ORG_SWITCH,
      readerPassword: PASSWORD,
      mode: () => current,
    });
    closers.push(() => gated.router.close());
  }, 300_000);

  afterAll(() => closeAll(closers));

  describe("when the organisation's variable is unset and a run executes", () => {
    /** @scenario "Switching a customer-run server back to postgres refuses rather than answering empty" */
    it("probes afresh and refuses lwql_not_provisioned, then answers again once set back with no new push", async () => {
      const keyRows = () =>
        server.admin
          .query({
            query: `SELECT count() AS n FROM ${server.database}.${LWQL_PROJECT_KEYS_VIEW}`,
            format: "JSONEachRow",
          })
          .then((result) => result.json<{ n: string }>());

      expect((await gated.countA()).rows.map((row) => Number(row.n))).toEqual([5]);
      const before = await keyRows();

      current = POSTGRES_MODE;
      const refusal = await refusalOf(gated.countA());

      current = PUSHED_MODE;
      const again = await gated.countA();

      expect(refusal?.code).toBe("lwql_not_provisioned");
      expect(again.rows.map((row) => Number(row.n))).toEqual([5]);
      expect(await keyRows()).toEqual(before);
    });
  });
});

describe("given a pushed organisation whose mode is unset and whose reader password variable is removed", () => {
  const ORG_ROLLBACK = "org-rolled-back";
  const DERIVED_PASSWORD = "password-derived-from-the-key-pepper-0123456789";
  const closers: Closer[] = [];
  let server: Server;
  let gated: Awaited<ReturnType<typeof gatedServiceOver>>;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "lwql-pushed-rollback",
      names: ["own"],
      environment: process.env,
      image: LWQL_CLICKHOUSE_TEST_IMAGE,
    });
    if (!endpoint) throw new Error("no ClickHouse endpoint was provisioned");
    server = serverOf(endpoint);
    closers.push(() => server.admin.close());
    // The server holds only the organisation's own password; the older release derives another.
    await provision({
      server,
      readers: [
        privateReaderOn({
          organizationId: ORG_ROLLBACK,
          password: "the-organisations-own-password-0123456789",
        }),
      ],
    });
    await seedTraces({ server, of: A, rows: 5 });
    await seedKeyRows({ server, rows: [{ KeyHash: boundHash(ORG_ROLLBACK, A), TenantId: A.id }] });
    gated = await gatedServiceOver({
      server,
      organizationId: ORG_ROLLBACK,
      readerPassword: DERIVED_PASSWORD,
      mode: () => POSTGRES_MODE,
    });
    closers.push(() => gated.router.close());
  }, 300_000);

  afterAll(() => closeAll(closers));

  describe("when a release that predates the mode runs a query for it", () => {
    /** @scenario "An older release after the runbook's rollback step refuses rather than answering empty" */
    it("cannot sign in as the reader and is refused lwql_not_provisioned", async () => {
      const login = createClient({
        url: server.origin,
        username: privateReaderNameOf({ organizationId: ORG_ROLLBACK }).username,
        password: DERIVED_PASSWORD,
        database: server.database,
        log: { level: ClickHouseLogLevel.OFF },
      });
      const signIn = await refusalOf(login.query({ query: "SELECT 1" })).finally(() =>
        login.close(),
      );

      const refusal = await refusalOf(gated.countA());

      // 516 is ClickHouse's AUTHENTICATION_FAILED: the refusal comes from the login, not a key row.
      expect(signIn?.code).toBe("516");
      expect(refusal?.code).toBe("lwql_not_provisioned");
    });
  });
});

describe.runIf(replicaUrls.length === 2)(
  "given a pushed server with two replicas, the route naming r1",
  () => {
    const ORG_REPLICAS = "org-replicated";
    const PASSWORD = "lwql-replicas-reader-password-0123456789";
    const database = `test_lwql_route_r1_${process.pid}`;
    const closers: Closer[] = [];
    let r1: Server;
    let r2: Server;
    let router: ReturnType<typeof routerTo>;

    beforeAll(async () => {
      const keeperPath = `/lwql-test/${database}-${Date.now()}`;
      r1 = serverOf({ url: replicaUrls[0]!, database });
      r2 = serverOf({ url: replicaUrls[1]!, database });
      for (const [index, server] of [r1, r2].entries()) {
        // Newest first: the database is dropped before its admin closes.
        closers.push(
          () => server.admin.close(),
          () => server.admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` }),
        );
        await server.admin.command({
          query:
            `CREATE DATABASE IF NOT EXISTS ${database} ENGINE = Replicated(` +
            `'${keeperPath}', 's1', 'r${index + 1}')`,
        });
      }
      // A detached database cannot be dropped, so r2's is attached again before its drop.
      closers.push(() => r2.admin.command({ query: `ATTACH DATABASE IF NOT EXISTS ${database}` }));
      await provision({
        server: r1,
        readers: [privateReaderOn({ organizationId: ORG_REPLICAS, password: PASSWORD })],
        keyMapStatement:
          `CREATE TABLE ${database}.${LWQL_PROJECT_KEYS_VIEW} (KeyHash String, TenantId String) ` +
          "ENGINE = ReplicatedMergeTree ORDER BY KeyHash",
      });
      await seedTraces({ server: r1, of: A, rows: 5 });
      // r2 stays registered in the group but answers nothing, as a stopped replica does.
      await r2.admin.command({ query: `DETACH DATABASE ${database}` });
      router = routerTo({
        server: r1,
        organizationId: ORG_REPLICAS,
        readerPassword: PASSWORD,
        mode: () => PUSHED_MODE,
      });
      closers.push(() => router.close());
    }, 300_000);

    afterAll(() => closeAll(closers));

    describe("when the organisation is reconciled and a run executes through the route", () => {
      /** @scenario "A reconcile completes and runs answer with the replica the route does not name down" */
      it("completes the reconcile on r1 and answers the run from r1", async () => {
        const routeUrl = new URL(replicaUrls[0]!);
        routeUrl.pathname = `/${database}`;
        const { projects } = await projectOverMemory({
          projects: [{ ...A, organizationId: ORG_REPLICAS }],
        });
        const reconcile = LwqlKeyMapPushService.create({
          projects,
          targets: LwqlRoutedPushTargetsService.create({
            route: () =>
              Promise.resolve<TenantRoute>({
                kind: "private",
                organizationId: ORG_REPLICAS,
                url: routeUrl.toString(),
              }),
            openRepository: ({ url }) => {
              const { statements, close } =
                ClickHouseLangWatchQLProvisioningRepository.openStatements({ url });
              return {
                repository: LwqlPushedKeyMapClickHouseRepository.create({ statements }),
                close,
              };
            },
          }),
          conflicts: MemoryLwqlKeyMapConflictRepository.create(),
          keyMapModeOf: () => PUSHED_MODE,
        });

        const outcome = await reconcile.push({ organizationId: ORG_REPLICAS, onFailure: "throw" });
        const result = await createLangWatchQLService({ executor: router, database }).execute({
          project: A,
          protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
          sql: COUNT_TRACES,
        });

        expect(outcome).toMatchObject({ kind: "pushed", inserted: 1, conflicts: 0 });
        expect(result.rows.map((row) => Number(row.n))).toEqual([5]);
      });
    });
  },
);
