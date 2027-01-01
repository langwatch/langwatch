import type * as Observability from "@langwatch/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lwqlAppFunctionNames } from "../../features/app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import {
  LWQL_PROJECT_KEYS_VIEW,
  LWQL_SCOPED_READER_GROUP,
} from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import { LangWatchQLCollectionBindingService } from "../../features/provisioning/services/langwatch-ql-collection-binding.service.ts";
import { LangWatchQLFilledJoinsService } from "../../features/provisioning/services/langwatch-ql-filled-joins.service.ts";
import { LangWatchQLPostgresMappingService } from "../../features/provisioning/services/langwatch-ql-postgres-mapping.service.ts";
import {
  LangWatchQLProductionProvisioningService,
  LWQL_POSTGRES_READER_ROLE,
} from "../../features/provisioning/services/langwatch-ql-production-provisioning.service.ts";
import { LangWatchQLRemovalsGrantService } from "../../features/provisioning/services/langwatch-ql-removals-grant.service.ts";
import {
  type LwqlAppOwnedDrift,
  LangWatchQLSelfProvisioningService,
} from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type {
  LwqlProvisioningDatabase,
  LwqlScopedViewState,
} from "../../repositories/langwatch-ql-postgres.repository.ts";
import { LWQL_COLLECTION_UNCONFIRMED } from "../../rules/langwatch-ql-collection-probe.rules.ts";
import { flooredViewNames } from "../../rules/lwql-dedup-floor.rules.ts";
import { traceIdsViewNames } from "../../rules/lwql-dedup-trace-ids.rules.ts";
import { windowedViewNames } from "../../rules/lwql-dedup-window.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  convergeLwqlAccessModel,
  findLwqlAppOwnedDrift,
  type LwqlConvergencePlan,
  LwqlProvisionTask,
} from "../lwql-provision.task.ts";

const { logCalls } = vi.hoisted(() => ({
  logCalls: [] as { level: string; fields: unknown; message: unknown }[],
}));
vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  const at =
    (level: string) =>
    (...args: unknown[]) => {
      logCalls.push({ level, fields: args.length > 1 ? args[0] : undefined, message: args.at(-1) });
    };
  return {
    ...actual,
    createLogger: () => ({
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      debug: at("debug"),
    }),
  };
});

const selfProvisioning = LangWatchQLSelfProvisioningService.create();
const removalsGrant = LangWatchQLRemovalsGrantService.create();

const collectionBinding = LangWatchQLCollectionBindingService.create();
const READER_PASSWORD = "reader-unit-secret";
const NAMES = {
  database: "langwatch",
  restrictedUser: "langwatch_lwql",
  settingsProfile: "lwql_restricted",
  keyMapTable: "api_key_tenants",
  tenantSetting: "custom_api_key_hash",
};

/** A PostgreSQL holding no scoped-reader group, as a deployment that never created one. */
const NO_GROUP: LwqlScopedViewState = {
  groupExists: false,
  scopedSchema: "absent",
  groupOnShared: [],
  copies: [],
};

/** The rows the scoped-reader state read returns for `state`; no rows for any other read. */
function scopedStateRows({
  query,
  views,
  state,
}: {
  query: string;
  views: unknown;
  state: LwqlScopedViewState;
}) {
  if (query.includes('"groupExists"')) {
    return [
      {
        groupExists: state.groupExists,
        scopedSchemaExists: state.scopedSchema !== "absent",
        scopedSchemaOwned: state.scopedSchema === "owned",
      },
    ];
  }
  if (!query.includes('"copyGranted"')) return [];
  const asked = Array.isArray(views) ? views.map(String) : [];
  return asked.map((view) => {
    const copy = state.copies.find((candidate) => candidate.view === view);
    // The project-keys copy is no part of what these cases vary: readable unless named.
    if (view === LWQL_PROJECT_KEYS_VIEW && copy === undefined) {
      return {
        view,
        groupOnShared: false,
        copyExists: true,
        copyPassesGuard: true,
        copyGranted: true,
      };
    }
    return {
      view,
      groupOnShared: state.groupOnShared.includes(view),
      copyExists: copy?.exists ?? false,
      copyPassesGuard: copy?.passesGuard ?? false,
      copyGranted: copy?.granted ?? false,
    };
  });
}

/**
 * A PostgreSQL that records each statement, or refuses each (or each matching `failing`) as one
 * without the privilege does. Its scoped-reader read answers `scoped`, or fails.
 */
function postgresThat({
  refuses,
  failing,
  scoped = NO_GROUP,
  probeFails = false,
}: {
  refuses: boolean;
  failing?: RegExp;
  scoped?: LwqlScopedViewState;
  probeFails?: boolean;
}) {
  const ran: string[] = [];
  const database: LwqlProvisioningDatabase = {
    $executeRawUnsafe: async (statement) => {
      if (refuses || failing?.test(statement)) {
        throw Object.assign(
          new Error("Raw query failed. Code: `42501`. Message: `permission denied`"),
          {
            code: "P2010",
            meta: { code: "42501" },
          },
        );
      }
      ran.push(statement);
      return 0;
    },
    $queryRawUnsafe: async (query, ...values) => {
      if (probeFails) throw new Error("probe refused");
      return scopedStateRows({ query, views: values[2], state: scoped });
    },
    $transaction: (fn) => fn({ $executeRawUnsafe: async () => 0 }),
  };
  return { ran, database };
}

type RemovalsGrant = "held" | "absent" | "written";

/** The reader's trace_removals grant and stored view bodies, as a fake ClickHouse answers them. */
function removalsServer({ grant, naming }: { grant: RemovalsGrant; naming: readonly string[] }) {
  let held = grant === "held";
  const writesGrant = (statement: string) =>
    grant === "written" && /^GRANT .*trace_removals/s.test(statement);
  return {
    observe(statement: string): void {
      held = held || writesGrant(statement);
    },
    /** The rows of a removals read; undefined for any other read. */
    answer(sql: string, params: Readonly<Record<string, unknown>> | undefined) {
      if (sql.includes("system.grants")) return [{ granted: held ? 1 : 0 }];
      if (!sql.includes("create_table_query")) return undefined;
      // Only the bodies naming trace_removals: a filled copy's check asks after another relation.
      if (params?.relation !== "trace_removals") return [];
      const asked = Array.isArray(params?.views) ? params.views.map(String) : [];
      return naming.filter((name) => asked.includes(name)).map((name) => ({ name }));
    },
  };
}

type FillMark = "held" | "absent" | "unreadable";

/** Each filled copy's mark and the stored view bodies naming a copy, as a fake ClickHouse holds. */
function filledCopyServer({ mark, naming }: { mark: FillMark; naming: readonly string[] }) {
  const copies = LangWatchQLFilledJoinsService.create()
    .filledJoins()
    .map((join) => join.table);
  return {
    /** The rows of a filled copy's read; undefined for any other read. */
    answer(sql: string, params: Readonly<Record<string, unknown>> | undefined) {
      if (sql.includes("AS marked FROM")) {
        if (mark !== "unreadable") return [{ marked: mark === "held" ? 1 : 0 }];
        throw Object.assign(new Error("Code: 60. DB::Exception: Unknown table"), {
          code: "60",
          type: "UNKNOWN_TABLE",
        });
      }
      const readsViewBodies = sql.includes("create_table_query");
      const namesCopy = copies.includes(String(params?.relation));
      if (!readsViewBodies || !namesCopy) return undefined;
      const asked = Array.isArray(params?.views) ? params.views.map(String) : [];
      return naming.filter((name) => asked.includes(name)).map((name) => ({ name }));
    },
  };
}

/** The two reads showing ClickHouse holds the app's collection values, by what tells them apart. */
const PROBES = {
  collection: "table = {relation:String}",
  appCredentials: "{password:String}",
} as const;

const noNamedCollection = () =>
  Object.assign(new Error("Code: 669. DB::Exception: no named collection"), {
    code: "669",
    type: "NAMED_COLLECTION_DOESNT_EXIST",
  });

/** A `postgresql(` probe's rows, or the refusal a missing collection or the failing probe gets. */
function answerProbe({
  sql,
  missing,
  failingProbe,
}: {
  sql: string;
  missing: boolean;
  failingProbe?: keyof typeof PROBES;
}) {
  if (missing) throw noNamedCollection();
  if (failingProbe && sql.includes(PROBES[failingProbe])) {
    throw Object.assign(new Error("Code: 614. DB::Exception: password authentication failed"), {
      code: "614",
      type: "POSTGRESQL_CONNECTION_FAILURE",
    });
  }
  return [{ name: "TenantId", type: "String" }];
}

/**
 * A ClickHouse that records DDL, fails `failing` and the named probe, holds `present` and runs as
 * `cluster`. With `collections` it holds only those (any other answers 669), and `bound` maps
 * each engine table to its collection.
 */
function clickHouseThat({
  failing,
  failingProbe,
  present = [],
  columns,
  cluster,
  mode = "rendered",
  schema = "public",
  collections,
  bound = {},
  removalsGrant = "absent",
  namingRemovals = [],
  fillMark = "absent",
  namingCopy = [],
  opensEveryPartition = false,
}: {
  failing?: RegExp;
  failingProbe?: keyof typeof PROBES;
  present?: readonly string[];
  /** When given, every present relation holds these columns and every app function exists. */
  columns?: readonly string[];
  cluster?: string;
  mode?: "rendered" | "sql";
  schema?: string;
  collections?: readonly string[];
  bound?: Record<string, string>;
  /** The reader's trace_removals grant: `written` is held once a run's GRANT names the table. */
  removalsGrant?: RemovalsGrant;
  /** The present views whose stored body names trace_removals. */
  namingRemovals?: readonly string[];
  /** Each filled copy's mark on this server. */
  fillMark?: FillMark;
  /** The present views whose stored body names a filled copy. */
  namingCopy?: readonly string[];
  /** A server from 26.3 on, whose FINAL reads open every partition by default. */
  opensEveryPartition?: boolean;
} = {}) {
  const ran: string[] = [];
  const probed: Record<string, unknown>[] = [];
  const removals = removalsServer({ grant: removalsGrant, naming: namingRemovals });
  const filledCopy = filledCopyServer({ mark: fillMark, naming: namingCopy });
  const missingCollection = (statement: string) => {
    const used = /(?:ENGINE = PostgreSQL|postgresql)\((\w+),/.exec(statement)?.[1];
    return collections !== undefined && used !== undefined && !collections.includes(used);
  };
  const plan: LwqlConvergencePlan = {
    request: {
      requested: true,
      complete: true,
      connection: {
        url: "http://127.0.0.1:8123",
        username: NAMES.restrictedUser,
        password: "restricted-unit-secret",
        database: NAMES.database,
        tenantSetting: NAMES.tenantSetting,
      },
      postgresReaderPassword: READER_PASSWORD,
      endpoint: { host: "postgres", port: 5432, database: "langwatch" },
    },
    names: NAMES,
    sourceDatabase: () => NAMES.database,
    schema,
    settings: { LWQL_ACCESS_MODEL_MODE: mode, CLICKHOUSE_CLUSTER: cluster },
    openRepository: () =>
      ClickHouseLangWatchQLProvisioningRepository.create({
        statements: {
          async command(statement) {
            if (failing?.test(statement) || missingCollection(statement)) {
              throw noNamedCollection();
            }
            removals.observe(statement);
            ran.push(statement);
          },
          rows: async (sql, params) => {
            const answered = filledCopy.answer(sql, params) ?? removals.answer(sql, params);
            if (answered) return answered;
            if (opensEveryPartition && sql.includes("defer_partition_pruning_after_final")) {
              return [{ value: "1" }];
            }
            if (sql.includes("system.named_collections")) {
              return (collections ?? []).map((name) => ({ name }));
            }
            if (sql.includes("engine_full")) {
              return Object.entries(bound).map(([name, collection]) => ({
                name,
                engine_full: `PostgreSQL(${collection}, \`table\` = 'lwql_x') SETTINGS postgresql_connection_pool_size = 2`,
              }));
            }
            if (sql.includes("postgresql(")) {
              probed.push({ sql, ...params });
              return answerProbe({ sql, missing: missingCollection(sql), failingProbe });
            }
            if (columns && sql.includes("system.functions")) {
              return lwqlAppFunctionNames().map((name) => ({ name }));
            }
            // As ClickHouse does: an inventory read returns only the relations it names.
            const named = params?.relations;
            const asked = present.filter((name) => !Array.isArray(named) || named.includes(name));
            if (columns && sql.includes("system.columns")) {
              return asked.map((table) => ({ table, columns }));
            }
            if (sql.includes("system.tables")) {
              return asked.map((name) => ({ name, comment: "" }));
            }
            return [];
          },
          insert: async () => undefined,
        },
      }),
  };
  /** Each engine table's comment as the statements that ran last left it. */
  const comments = () =>
    Object.fromEntries(
      ran.flatMap((statement) => {
        const stamped = /TABLE [^ .]+\.([^ ]+) .*ENGINE = PostgreSQL.* COMMENT '([^']*)'$/s.exec(
          statement,
        );
        return stamped ? [[stamped[1], stamped[2]]] : [];
      }),
    );
  return { ran, plan, probed, comments };
}

beforeEach(() => {
  logCalls.length = 0;
});

function untouchedDatabase(): LwqlProvisioningDatabase {
  return { $executeRawUnsafe: vi.fn(), $queryRawUnsafe: vi.fn(), $transaction: vi.fn() };
}

describe("LwqlProvisionTask", () => {
  describe("given no LWQL_* environment is configured", () => {
    /** @scenario "A task runs by name with its arguments" */
    it("is named lwql-provision and skips without touching the database", async () => {
      const database = untouchedDatabase();
      const task = LwqlProvisionTask.create({ database: () => database, source: {} });
      expect(task.name).toBe("lwql-provision");

      const controller = new AbortController();
      await task.run({ args: [], signal: controller.signal });

      expect(database.$executeRawUnsafe).not.toHaveBeenCalled();
    });
  });

  describe("when the deploy sets SKIP_LWQL_PROVISION", () => {
    /** @scenario "The operator opt-out skips LangWatchQL provisioning in the boot chain" */
    it("provisions nothing and reads no project rows", async () => {
      const database = untouchedDatabase();
      const task = LwqlProvisionTask.create({
        database: () => database,
        source: {},
        skipped: true,
      });

      await task.run({ args: [], signal: new AbortController().signal });

      expect(database.$executeRawUnsafe).not.toHaveBeenCalled();
    });
  });

  describe("when the restricted password is set but the reader password never arrived", () => {
    it("declines this boot without touching either database", async () => {
      const database = untouchedDatabase();
      const task = LwqlProvisionTask.create({
        database: () => database,
        source: {
          CLICKHOUSE_URL: "http://admin:secret@clickhouse:8123/langwatch",
          LWQL_CLICKHOUSE_PASSWORD: "restricted",
          DATABASE_URL: "postgresql://app:secret@postgres/langwatch",
        },
      });

      await task.run({ args: [], signal: new AbortController().signal });

      expect(database.$transaction).not.toHaveBeenCalled();
      expect(database.$executeRawUnsafe).not.toHaveBeenCalled();
    });
  });

  describe("when CLICKHOUSE_URL parses but names an invalid database identifier", () => {
    /** @scenario "An unparsable ClickHouse database name does not crash boot" */
    it("returns without throwing instead of crashing the deploy task", async () => {
      const database = untouchedDatabase();
      const task = LwqlProvisionTask.create({
        database: () => database,
        source: {
          LWQL_CLICKHOUSE_PASSWORD: "restricted-pw",
          LWQL_POSTGRES_READER_PASSWORD: "reader-pw",
          CLICKHOUSE_URL: "http://clickhouse:8123/bad-db!",
          DATABASE_URL: "postgresql://app:app@postgres:5432/app",
        },
      });

      await expect(
        task.run({ args: [], signal: new AbortController().signal }),
      ).resolves.toBeUndefined();
      expect(database.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("when the upgrade's reconciler runs it and the provisioning fails", () => {
    /** @scenario "A LangWatchQL provisioning failure fails the upgrade run" */
    it("rejects instead of logging and continuing", async () => {
      const task = LwqlProvisionTask.create({
        database: () => untouchedDatabase(),
        source: {
          LWQL_CLICKHOUSE_PASSWORD: "restricted-pw",
          LWQL_POSTGRES_READER_PASSWORD: "reader-pw",
          CLICKHOUSE_URL: "http://clickhouse:8123/bad-db!",
          DATABASE_URL: "postgresql://app:app@postgres:5432/app",
        },
        failOnError: true,
      });

      await expect(task.run({ args: [], signal: new AbortController().signal })).rejects.toThrow(
        'Invalid database name: "bad-db!"',
      );
    });
  });
});

function describeReconvergenceCheck() {
  describe("when the reconvergence check names only the drift it found", () => {
    const only = (drift: Partial<LwqlAppOwnedDrift>): LwqlAppOwnedDrift => ({
      clickHouse: [],
      postgres: [],
      isKeyMapMissing: false,
      ...drift,
    });
    const engineTable = selfProvisioning
      .appOwnedRelations({ names: NAMES })
      .find((name) => name.endsWith("_pg"));
    const approvedViews = selfProvisioning.approvedPostgresViews();
    const viewStatements = (view: string) =>
      LangWatchQLProductionProvisioningService.create().postgresApprovedViewStatements({
        schema: "public",
        readerRole: LWQL_POSTGRES_READER_ROLE,
        views: selfProvisioning.postgresDatasets({ approvedViews: [view] }),
      });

    /** @scenario "The reconvergence check skips the PostgreSQL half when the reader role and approved views are in place" */
    it("skips the PostgreSQL half when no approved view drifted, or PostgreSQL was unread", async () => {
      for (const postgresDrift of [[], "unknown"] as const) {
        const postgres = postgresThat({ refuses: false });
        const clickHouse = clickHouseThat();

        await convergeLwqlAccessModel({
          database: postgres.database,
          plan: clickHouse.plan,
          failOnError: true,
          only: only({ clickHouse: [engineTable ?? ""], postgres: postgresDrift }),
        });

        expect(postgres.ran).toEqual([]);
        expect(clickHouse.ran.filter((s) => s.includes("ENGINE = PostgreSQL"))).toHaveLength(1);
      }
    });

    /** @scenario "The reconvergence check skips the PostgreSQL half when the reader role and approved views are in place" */
    it("runs no ClickHouse DDL when only PostgreSQL drifted", async () => {
      const postgres = postgresThat({ refuses: false });
      const clickHouse = clickHouseThat();

      await convergeLwqlAccessModel({
        database: postgres.database,
        plan: clickHouse.plan,
        failOnError: true,
        only: only({ postgres: [{ kind: "shared", view: approvedViews[0] ?? "", absent: true }] }),
      });

      expect(postgres.ran.length).toBeGreaterThan(0);
      expect(clickHouse.ran).toEqual([]);
    });

    /** @scenario "An older worker never rewrites a newer view for columns it does not declare" */
    it("creates only the absent view, grants each gap and never revokes the shared reader", async () => {
      const [absent, ungranted, untouched] = approvedViews;
      if (!absent || !ungranted || !untouched) throw new Error("the catalog maps too few datasets");
      const postgres = postgresThat({ refuses: false });
      const ran = (statement: string) => postgres.ran.some((run) => run.endsWith(statement));

      await convergeLwqlAccessModel({
        database: postgres.database,
        plan: clickHouseThat().plan,
        failOnError: true,
        only: only({
          postgres: [
            { kind: "shared", view: absent, absent: true },
            { kind: "shared", view: ungranted, absent: false },
          ],
        }),
      });

      expect(viewStatements(absent).every(ran)).toBe(true);
      expect(viewStatements(ungranted).some(ran)).toBe(false);
      expect(viewStatements(untouched).some(ran)).toBe(false);
      const grants = postgres.ran.join("\n");
      expect(grants).toContain(`GRANT SELECT ON "public"."${absent}"`);
      expect(grants).toContain(`GRANT SELECT ON "public"."${ungranted}"`);
      expect(grants).not.toContain(`GRANT SELECT ON "public"."${untouched}" TO`);
      expect(grants).not.toMatch(/ALTER ROLE|CREATE ROLE/);
      expect(grants).not.toContain(`FROM "${LWQL_POSTGRES_READER_ROLE}"`);
      const revokes = grants.match(/REVOKE[^;']*/g) ?? [];
      expect(revokes.length).toBeGreaterThan(0);
      for (const revoke of revokes) {
        expect(revoke).toMatch(new RegExp(`FROM "${LWQL_SCOPED_READER_GROUP}"$`));
      }
    });

    /** @scenario "The reconvergence check guards every scoped copy" */
    it("revokes the group first, rebuilds only the absent and unscoped copies, then grants", async () => {
      const [onShared, absent, unscoped, ungranted] = approvedViews;
      if (!onShared || !absent || !unscoped || !ungranted) {
        throw new Error("the catalog maps too few datasets");
      }
      const postgres = postgresThat({ refuses: false });
      const copyCreated = (view: string) =>
        postgres.ran.some((run) => run.includes(`CREATE OR REPLACE VIEW "lwql_scoped"."${view}"`));

      await convergeLwqlAccessModel({
        database: postgres.database,
        plan: clickHouseThat().plan,
        failOnError: true,
        only: only({
          postgres: [
            { kind: "group-on-shared", view: onShared },
            { kind: "scoped", view: absent, repair: "absent" },
            { kind: "scoped", view: unscoped, repair: "unscoped" },
            { kind: "scoped", view: ungranted, repair: "ungranted" },
          ],
        }),
      });

      const [first = ""] = postgres.ran;
      expect(first).toContain(`REVOKE SELECT ON "public"."${onShared}" FROM`);
      expect(first).toContain(`REVOKE SELECT ON "lwql_scoped"."${unscoped}" FROM`);
      expect(first).not.toMatch(/\bGRANT\b|\bCREATE\b/);
      expect(
        postgres.ran.filter((run) => run.includes(`CREATE OR REPLACE VIEW "public".`)),
      ).toEqual([]);
      expect([onShared, absent, unscoped, ungranted].map(copyCreated)).toEqual([
        false,
        true,
        true,
        false,
      ]);
      const groupGrants =
        postgres.ran.find((run) => run.includes('GRANT USAGE ON SCHEMA "lwql_scoped"')) ?? "";
      expect(groupGrants).toContain('GRANT USAGE ON SCHEMA "lwql_scoped"');
      for (const view of approvedViews) {
        expect(groupGrants).toContain(`GRANT SELECT ON "lwql_scoped"."${view}" TO`);
      }
      // Not a gap here, so the project-keys copy is neither rebuilt nor re-granted.
      expect(
        postgres.ran.filter((run) => run.includes(`"lwql_scoped"."${LWQL_PROJECT_KEYS_VIEW}"`)),
      ).toEqual([]);
    });

    /** @scenario "An older worker never rewrites a newer view for columns it does not declare" */
    it("warns with the copies the scoped-reader group cannot select, after a deploy and a repair", async () => {
      const [first, second] = approvedViews;
      if (!first || !second) throw new Error("the catalog maps too few datasets");
      const readable = approvedViews.map((view) => ({
        view,
        exists: true,
        passesGuard: true,
        granted: true,
      }));
      const warned = async (failing: readonly string[], drift?: LwqlAppOwnedDrift) => {
        logCalls.length = 0;
        const copies = readable.map((copy) =>
          failing.includes(copy.view) ? { ...copy, passesGuard: false, granted: false } : copy,
        );
        await convergeLwqlAccessModel({
          database: postgresThat({
            refuses: false,
            scoped: { groupExists: true, scopedSchema: "owned", groupOnShared: [], copies },
          }).database,
          plan: clickHouseThat().plan,
          ...(drift ? { only: drift } : {}),
        });
        return logCalls.filter(
          (call) => call.level === "warn" && String(call.message).includes("group has no SELECT"),
        );
      };
      const repair = only({ postgres: [{ kind: "scoped", view: first, repair: "unscoped" }] });

      for (const drift of [undefined, repair]) {
        expect((await warned([first, second], drift)).map((call) => call.fields)).toEqual([
          { views: [first, second] },
        ]);
        expect(await warned([], drift)).toEqual([]);
      }
    });

    it("logs and carries on when the scoped-reader read fails", async () => {
      logCalls.length = 0;

      await convergeLwqlAccessModel({
        database: postgresThat({ refuses: false, probeFails: true }).database,
        plan: clickHouseThat().plan,
        failOnError: true,
      });

      const warnings = logCalls.filter((call) => call.level === "warn");
      expect(warnings.some((call) => String(call.message).includes("could not read"))).toBe(true);
    });

    /** @scenario "Without CREATE on the database, the scoped part fails closed" */
    it("logs one warning naming the absent scoped schema, and converges the rest", async () => {
      logCalls.length = 0;
      const postgres = postgresThat({
        refuses: false,
        scoped: { ...NO_GROUP, groupExists: true },
      });

      await convergeLwqlAccessModel({
        database: postgres.database,
        plan: clickHouseThat().plan,
        failOnError: true,
      });

      const scopedWarnings = logCalls.filter(
        (call) => call.level === "warn" && String(call.message).includes("scoped"),
      );
      expect(scopedWarnings.map((call) => call.message)).toEqual([
        expect.stringContaining("lwql_scoped is absent"),
      ]);
      expect(postgres.ran.some((run) => run.includes("ALTER ROLE"))).toBe(true);
    });

    /** @scenario "A scoped schema marked as another installation's is left alone" */
    it("logs one warning when lwql_scoped is another installation's", async () => {
      logCalls.length = 0;

      await convergeLwqlAccessModel({
        database: postgresThat({
          refuses: false,
          scoped: { ...NO_GROUP, groupExists: true, scopedSchema: "foreign" },
        }).database,
        plan: clickHouseThat().plan,
        failOnError: true,
      });

      const scopedWarnings = logCalls.filter(
        (call) => call.level === "warn" && String(call.message).includes("scoped"),
      );
      expect(scopedWarnings.map((call) => call.message)).toEqual([
        expect.stringContaining("not marked as this installation's"),
      ]);
    });

    /** @scenario "Without CREATE on the database, the scoped part fails closed" */
    it("runs the group's revokes before any DDL, and the scoped batch after the shared one", async () => {
      const postgres = postgresThat({ refuses: false });

      await convergeLwqlAccessModel({
        database: postgres.database,
        plan: clickHouseThat().plan,
        failOnError: true,
      });

      const at = (pattern: string) => postgres.ran.findIndex((run) => run.includes(pattern));
      const revokeFirst = at(`REVOKE USAGE ON SCHEMA "public" FROM "${LWQL_SCOPED_READER_GROUP}"`);
      expect(revokeFirst).toBe(0);
      expect(at('CREATE OR REPLACE VIEW "public".')).toBeGreaterThan(revokeFirst);
      expect(at('CREATE SCHEMA "lwql_scoped"')).toBeGreaterThan(at("ALTER ROLE"));
      expect(at('CREATE OR REPLACE VIEW "lwql_scoped".')).toBeGreaterThan(
        at('CREATE SCHEMA "lwql_scoped"'),
      );
      const groupGrant = at('GRANT USAGE ON SCHEMA "lwql_scoped"');
      expect(groupGrant).toBeGreaterThan(at('CREATE OR REPLACE VIEW "lwql_scoped".'));
      // The new view comes after the group's grants, so a failure in it skips none of them.
      expect(
        at(`CREATE OR REPLACE VIEW "lwql_scoped"."${LWQL_PROJECT_KEYS_VIEW}"`),
      ).toBeGreaterThan(groupGrant);
    });

    /** @scenario "Without CREATE on the database, the scoped part fails closed" */
    it("logs a failed scoped batch at warn and still resolves, the shared half converged", async () => {
      logCalls.length = 0;
      const postgres = postgresThat({ refuses: false, failing: /CREATE SCHEMA "lwql_scoped"/ });

      await expect(
        convergeLwqlAccessModel({
          database: postgres.database,
          plan: clickHouseThat().plan,
          failOnError: true,
        }),
      ).resolves.toBeUndefined();

      expect(logCalls).toContainEqual(
        expect.objectContaining({
          level: "warn",
          message: expect.stringContaining("could not write the scoped-reader copies"),
        }),
      );
      expect(logCalls.filter((call) => call.level === "error")).toEqual([]);
      expect(postgres.ran.some((run) => run.includes("ALTER ROLE"))).toBe(true);
      expect(
        postgres.ran.some((run) => run.includes('CREATE OR REPLACE VIEW "lwql_scoped".')),
      ).toBe(false);
    });

    /** @scenario "An older worker never rewrites a newer view for columns it does not declare" */
    it("keeps the revokes and the full grants on a deploy's converge", async () => {
      const postgres = postgresThat({ refuses: false });

      await convergeLwqlAccessModel({ database: postgres.database, plan: clickHouseThat().plan });

      expect(postgres.ran.some((run) => run.includes("REVOKE ALL"))).toBe(true);
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("logs its own failure at warn in other words than the alert, where a deploy logs the alert", async () => {
      const failing = /ENGINE = PostgreSQL/;
      const logsOf = async (drift: LwqlAppOwnedDrift | undefined, refuses: boolean) => {
        logCalls.length = 0;
        await convergeLwqlAccessModel({
          database: postgresThat({ refuses }).database,
          plan: clickHouseThat({ failing }).plan,
          ...(drift ? { only: drift } : {}),
        });
        return logCalls;
      };
      const alerts = [
        "lwql provisioning failed creating ClickHouse objects",
        "lwql provisioning failed creating PostgreSQL objects",
      ];
      const gap = { kind: "shared" as const, view: approvedViews[0] ?? "", absent: true };

      const check = await logsOf(only({ clickHouse: [engineTable ?? ""], postgres: [gap] }), true);
      expect(check.filter((call) => call.level === "error")).toEqual([]);
      expect(check.filter((call) => alerts.includes(String(call.message)))).toEqual([]);
      expect(check).toContainEqual(
        expect.objectContaining({
          level: "warn",
          fields: expect.objectContaining({ code: "P2010", sqlState: "42501" }),
          message: "lwql reconvergence statement failed",
        }),
      );

      const deploy = await logsOf(undefined, true);
      const errors = deploy.filter((call) => call.level === "error").map((call) => call.message);
      expect(errors).toEqual(expect.arrayContaining(alerts));
    });
  });
}

function describeEngineTableRebuild() {
  describe("when engine tables are to be rebuilt on the app's collection values", () => {
    const engineTables = selfProvisioning.engineTablesIn({ only: undefined });
    const [staleTable, absentTable] = engineTables;
    const tables = () => {
      if (!staleTable || !absentTable) {
        throw new Error("the catalog maps too few PostgreSQL datasets");
      }
      return { stale: staleTable, absent: absentTable };
    };
    const fingerprint = collectionBinding.credentialFingerprint({
      postgres: {
        endpoint: { host: "postgres", port: 5432, database: "langwatch" },
        readerPassword: READER_PASSWORD,
      },
      schema: "public",
    });
    const check = (clickHouse: ReturnType<typeof clickHouseThat>) => {
      const { stale, absent } = tables();
      return convergeLwqlAccessModel({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
        failOnError: true,
        only: { clickHouse: [stale, absent], postgres: [], isKeyMapMissing: false },
      });
    };
    const rebuilt = (clickHouse: ReturnType<typeof clickHouseThat>, table: string) =>
      clickHouse.ran.filter((s) => s.includes(`.${table} (`) && s.includes("ENGINE = PostgreSQL"));

    /** @scenario "The collection probe reads the approved view in the app's PostgreSQL schema" */
    it("binds the app's PostgreSQL schema into both probe reads", async () => {
      const { stale } = tables();
      const clickHouse = clickHouseThat({ present: [stale], schema: "langwatch_db" });

      await check(clickHouse);

      expect(clickHouse.probed.map((probe) => probe.schema)).toEqual([
        "langwatch_db",
        "langwatch_db",
      ]);
      expect(
        clickHouse.probed.every((probe) => String(probe.sql).includes("{schema:String}")),
      ).toBe(true);
      expect(rebuilt(clickHouse, stale)).toEqual([
        expect.stringContaining("schema='langwatch_db'"),
      ]);
    });

    /** @scenario "The reconvergence check rebuilds an engine table built on other credentials" */
    it("reads through the collection and with the app's own values, then rebuilds each stamped", async () => {
      const { stale, absent } = tables();
      const clickHouse = clickHouseThat({ present: [stale] });

      await check(clickHouse);

      expect(clickHouse.probed).toEqual([
        expect.objectContaining({ sql: expect.stringContaining(PROBES.collection) }),
        expect.objectContaining({ password: READER_PASSWORD, user: LWQL_POSTGRES_READER_ROLE }),
      ]);
      for (const probe of clickHouse.probed) {
        expect(probe.sql).toMatch(/^DESCRIBE TABLE postgresql\(/);
        expect(probe.sql).not.toContain(READER_PASSWORD);
      }
      for (const table of [stale, absent]) {
        expect(rebuilt(clickHouse, table)).toEqual([expect.stringContaining(fingerprint)]);
      }
    });

    /** @scenario "No engine table is rebuilt until ClickHouse holds the app's collection values" */
    it.each(["collection", "appCredentials"] as const)(
      "leaves a present engine table in place when the %s read fails, and still creates an absent one unstamped",
      async (failingProbe) => {
        const { stale, absent } = tables();
        const clickHouse = clickHouseThat({ present: [stale], failingProbe });

        await expect(check(clickHouse)).rejects.toMatchObject({
          type: LWQL_COLLECTION_UNCONFIRMED,
          read: failingProbe,
        });

        expect(rebuilt(clickHouse, stale)).toEqual([]);
        expect(clickHouse.ran.some((s) => s.includes(`.${stale} AS`))).toBe(false);
        expect(rebuilt(clickHouse, absent)).toEqual([expect.not.stringContaining("COMMENT")]);
        expect(logCalls).toContainEqual(
          expect.objectContaining({
            level: "warn",
            fields: expect.objectContaining({ read: failingProbe, clickhouseCode: 614 }),
          }),
        );
        expect(JSON.stringify(logCalls)).not.toContain(READER_PASSWORD);
      },
    );

    /** @scenario "No engine table is rebuilt until ClickHouse holds the app's collection values" */
    it("replaces a deploy's engine tables unstamped when a read fails, so a later check rebuilds them", async () => {
      const clickHouse = clickHouseThat({ present: engineTables, failingProbe: "collection" });

      await convergeLwqlAccessModel({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
        failOnError: true,
      });

      const replaced = clickHouse.ran.filter((s) => s.includes("ENGINE = PostgreSQL"));
      expect(replaced.length).toBe(engineTables.length);
      for (const statement of replaced) expect(statement).not.toContain("COMMENT");
    });

    describe("when a sql-mode deploy converges", () => {
      const deploy = async (clickHouse: ReturnType<typeof clickHouseThat>) => {
        await convergeLwqlAccessModel({
          database: postgresThat({ refuses: false }).database,
          plan: clickHouse.plan,
          failOnError: true,
        });
        return clickHouse.ran.filter((s) => s.includes("ENGINE = PostgreSQL"));
      };

      /** @scenario "An engine table carries a fingerprint of the named collection's values, never the password" */
      it("stamps the engine tables unprobed once its own batch rewrote the collection", async () => {
        const clickHouse = clickHouseThat({ present: engineTables, mode: "sql" });

        const replaced = await deploy(clickHouse);

        expect(replaced.length).toBe(engineTables.length);
        for (const statement of replaced) expect(statement).toContain(fingerprint);
        expect(clickHouse.probed).toEqual([]);
      });

      /** @scenario "No engine table is rebuilt until ClickHouse holds the app's collection values" */
      it("probes when the collection statements were skipped, and leaves the tables unstamped when a read fails", async () => {
        const clickHouse = clickHouseThat({
          present: engineTables,
          mode: "sql",
          failing: /^(DROP|CREATE) NAMED COLLECTION/,
          failingProbe: "collection",
        });

        const replaced = await deploy(clickHouse);

        expect(clickHouse.probed).toHaveLength(1);
        expect(replaced.length).toBe(engineTables.length);
        for (const statement of replaced) expect(statement).not.toContain("COMMENT");
      });
    });

    /** @scenario "The reconvergence check rebuilds an engine table built on other credentials" */
    it("probes on a sql-mode check too, so the next check finds its rebuilt table converged", async () => {
      const { stale } = tables();
      const clickHouse = clickHouseThat({ present: [stale], mode: "sql" });

      await check(clickHouse);

      expect(clickHouse.probed).toHaveLength(2);
      const next = selfProvisioning.findDrift({
        names: NAMES,
        relations: [stale],
        functions: [],
        found: { relations: [stale], functions: [], comments: clickHouse.comments(), columns: {} },
        credentialFingerprint: fingerprint,
      });
      expect(next.objects).toEqual([]);
    });

    /** @scenario "The credential reads cover every replica of a cluster" */
    it("runs each read on every replica of the named cluster, reading no row", async () => {
      const { stale } = tables();
      const clickHouse = clickHouseThat({ present: [stale], cluster: "langwatch" });

      await check(clickHouse);

      expect(clickHouse.probed).toHaveLength(2);
      for (const probe of clickHouse.probed) {
        expect(probe).toMatchObject({ cluster: "langwatch" });
        expect(probe.sql).toMatch(
          /^SELECT count\(\) FROM clusterAllReplicas\(\{cluster:String\}, postgresql\(.*\)\) WHERE TenantId = ''$/,
        );
        expect(probe.sql).not.toContain(READER_PASSWORD);
      }
      expect(rebuilt(clickHouse, stale)).toEqual([expect.stringContaining(fingerprint)]);
    });

    /** @scenario "The credential reads cover every replica of a cluster" */
    it("leaves the tables in place when a replica fails either read", async () => {
      const { stale } = tables();
      const clickHouse = clickHouseThat({
        present: [stale],
        cluster: "langwatch",
        failingProbe: "collection",
      });

      await expect(check(clickHouse)).rejects.toMatchObject({ type: LWQL_COLLECTION_UNCONFIRMED });
      expect(rebuilt(clickHouse, stale)).toEqual([]);
    });
  });
}

describe("given a shared server whose FINAL reads open every partition", () => {
  /** @scenario "The reader's profile keeps FINAL reads inside their time bound" */
  it("adds the setting after the profile in sql mode, and nothing in rendered mode", async () => {
    const converged = async (mode: "rendered" | "sql") => {
      const clickHouse = clickHouseThat({ mode, opensEveryPartition: true });
      await convergeLwqlAccessModel({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
        failOnError: true,
      });
      return clickHouse.ran.filter((statement) => statement.includes("SETTINGS PROFILE"));
    };

    expect((await converged("sql")).at(-1)).toBe(
      `ALTER SETTINGS PROFILE ${NAMES.settingsProfile} ADD SETTINGS defer_partition_pruning_after_final = 0 CONST`,
    );
    expect((await converged("rendered")).filter((s) => s.startsWith("ALTER"))).toEqual([]);
  });
});

describe("convergeLwqlAccessModel", () => {
  describe("when PostgreSQL refuses the reader role, as a managed server without CREATEROLE does", () => {
    /** @scenario "A PostgreSQL failure does not stop the ClickHouse objects converging" */
    it("logs its own message, still converges ClickHouse, then fails the run", async () => {
      const postgres = postgresThat({ refuses: true });
      const clickHouse = clickHouseThat();

      await expect(
        convergeLwqlAccessModel({
          database: postgres.database,
          plan: clickHouse.plan,
          failOnError: true,
        }),
      ).rejects.toMatchObject({ code: "P2010" });

      expect(clickHouse.ran.some((statement) => statement.includes("ENGINE = PostgreSQL"))).toBe(
        true,
      );
      expect(logCalls).toContainEqual(
        expect.objectContaining({
          level: "error",
          fields: expect.objectContaining({ code: "P2010", sqlState: "42501" }),
          message: "lwql provisioning failed creating PostgreSQL objects",
        }),
      );
      expect(JSON.stringify(logCalls)).not.toContain(READER_PASSWORD);
    });
  });

  describeReconvergenceCheck();
  describeEngineTableRebuild();
});

describe("convergeLwqlAccessModel across the named collections a server holds", () => {
  describe("when an upgrade converges before the ClickHouse pods roll onto the new access config", () => {
    /** @scenario "Rendered mode keeps the named collection released chart installs bound their engine tables to" */
    it("succeeds against a server that still mounts only the released lwql_postgres collection", async () => {
      // Any collection but the one a released config store mounts answers 669.
      const clickHouse = clickHouseThat({ failing: /ENGINE = PostgreSQL\((?!lwql_postgres,)/ });

      await expect(
        convergeLwqlAccessModel({
          database: postgresThat({ refuses: false }).database,
          plan: clickHouse.plan,
          failOnError: true,
        }),
      ).resolves.toBeUndefined();

      const engineTables = clickHouse.ran.filter((s) => s.includes("ENGINE = PostgreSQL"));
      expect(engineTables.length).toBeGreaterThan(0);
      expect(engineTables.every((s) => s.includes("ENGINE = PostgreSQL(lwql_postgres,"))).toBe(
        true,
      );
    });
  });

  describe("when the server holds the released name, the per-database alias, or both", () => {
    const ALIAS = "lwql_postgres_langwatch";
    const engineTableNames = [
      ...new Set(
        selfProvisioning.appOwnedRelations({ names: NAMES }).filter((name) => name.endsWith("_pg")),
      ),
    ];
    const [first, second] = engineTableNames;
    const bindingsOf = (ran: readonly string[]) =>
      Object.fromEntries(
        ran.flatMap((statement) => {
          const match = /TABLE \S*?\.?`?(\w+)`? \(.*ENGINE = PostgreSQL\((\w+),/.exec(statement);
          return match ? [[match[1], match[2]]] : [];
        }),
      );
    const converge = async (clickHouse: ReturnType<typeof clickHouseThat>) => {
      await convergeLwqlAccessModel({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
        failOnError: true,
      });
      return bindingsOf(clickHouse.ran);
    };

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("binds every table to lwql_postgres when only the released name exists", async () => {
      const bindings = await converge(clickHouseThat({ collections: ["lwql_postgres"] }));

      expect(Object.keys(bindings).length).toBeGreaterThan(0);
      expect(new Set(Object.values(bindings))).toEqual(new Set(["lwql_postgres"]));
    });

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("keeps every table on the per-database name when only that name exists", async () => {
      const bound = Object.fromEntries(engineTableNames.map((table) => [table, ALIAS]));
      const bindings = await converge(clickHouseThat({ collections: [ALIAS], bound }));

      expect(new Set(Object.values(bindings))).toEqual(new Set([ALIAS]));
    });

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("keeps each table's binding when both exist, and binds a new table to lwql_postgres", async () => {
      if (!first || !second) throw new Error("the catalog maps too few PostgreSQL datasets");
      const bindings = await converge(
        clickHouseThat({
          collections: ["lwql_postgres", ALIAS],
          bound: { [first]: ALIAS, [second]: "lwql_postgres" },
        }),
      );

      expect(bindings[first]).toBe(ALIAS);
      expect(bindings[second]).toBe("lwql_postgres");
      const unbound = engineTableNames.filter((table) => table !== first && table !== second);
      expect(unbound.every((table) => bindings[table] === "lwql_postgres")).toBe(true);
    });

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("rebinds a table whose collection is gone to the one the server holds", async () => {
      if (!first) throw new Error("the catalog maps no PostgreSQL dataset");
      const bindings = await converge(
        clickHouseThat({ collections: [ALIAS], bound: { [first]: "lwql_postgres" } }),
      );

      expect(bindings[first]).toBe(ALIAS);
    });

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("repairs a drifted table on the collection the server holds", async () => {
      if (!first) throw new Error("the catalog maps no PostgreSQL dataset");
      const clickHouse = clickHouseThat({ collections: [ALIAS] });

      await convergeLwqlAccessModel({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
        failOnError: true,
        only: { clickHouse: [first], postgres: [], isKeyMapMissing: false },
      });

      expect(bindingsOf(clickHouse.ran)).toEqual({ [first]: ALIAS });
    });

    /** @scenario "A rendered converge binds each engine table to a collection the server holds" */
    it("fails at the engine tables, as before, when neither name exists", async () => {
      await expect(
        convergeLwqlAccessModel({
          database: postgresThat({ refuses: false }).database,
          plan: clickHouseThat({ collections: [] }).plan,
          failOnError: true,
        }),
      ).rejects.toMatchObject({ code: "669" });
    });
  });
});

describe("when a PostgreSQL-backed view lacks a column over a current engine table", () => {
  const view = LWQL_VIEW_CATALOG.find((entry) => entry.postgres !== undefined);
  if (!view) throw new Error("the catalog maps no PostgreSQL dataset");
  const present = [view.sourceTable, view.name];
  const fingerprint = collectionBinding.credentialFingerprint({
    postgres: {
      endpoint: { host: "postgres", port: 5432, database: "langwatch" },
      readerPassword: READER_PASSWORD,
    },
    schema: "public",
  });
  const drift = selfProvisioning.findDrift({
    names: NAMES,
    relations: present,
    functions: [],
    found: {
      relations: present,
      functions: [],
      comments: {
        [view.sourceTable]: LangWatchQLPostgresMappingService.create().credentialComment({
          fingerprint,
        }),
      },
      columns: { [view.name]: view.columns.slice(1).map((column) => column.name) },
    },
    credentialFingerprint: fingerprint,
  });
  const converge = (clickHouse: ReturnType<typeof clickHouseThat>) =>
    convergeLwqlAccessModel({
      database: postgresThat({ refuses: false }).database,
      plan: clickHouse.plan,
      failOnError: true,
      only: { clickHouse: drift.objects, postgres: [], isKeyMapMissing: false },
    });
  const rebuilt = (clickHouse: ReturnType<typeof clickHouseThat>) =>
    clickHouse.ran.findIndex(
      (s) => s.includes(`.${view.sourceTable} (`) && s.includes("ENGINE = PostgreSQL"),
    );
  const replacesView = (statement: string) =>
    new RegExp(`^CREATE OR REPLACE VIEW [^ .]+\\.${view.name}\\n`).test(statement);

  /** @scenario "The reconvergence check rebuilds the engine table under a PostgreSQL-backed view that lacks a column" */
  it("names the engine table, then rebuilds it stamped before replacing the view", async () => {
    expect(drift.objects).toEqual(present);
    const clickHouse = clickHouseThat({ present });

    await converge(clickHouse);

    const engineAt = rebuilt(clickHouse);
    expect(clickHouse.ran[engineAt]).toContain(fingerprint);
    expect(clickHouse.ran.findIndex(replacesView)).toBeGreaterThan(engineAt);
  });

  /** @scenario "The reconvergence check rebuilds the engine table under a PostgreSQL-backed view that lacks a column" */
  it("leaves the engine table and its view in place while the named collection cannot be confirmed", async () => {
    const clickHouse = clickHouseThat({ present, failingProbe: "collection" });

    await expect(converge(clickHouse)).rejects.toMatchObject({ type: LWQL_COLLECTION_UNCONFIRMED });
    expect(rebuilt(clickHouse)).toBe(-1);
    expect(clickHouse.ran.some(replacesView)).toBe(false);
  });
});

describe("when a view a deploy left stale drifts while the collection cannot be confirmed", () => {
  const [engineTable] = selfProvisioning.engineTablesIn({ only: undefined });
  if (!engineTable) throw new Error("the catalog maps no PostgreSQL engine table");

  /** @scenario "The reconvergence check replaces a view a deploy left on an older definition" */
  it("replaces the view over a fact table, then raises the unconfirmed collection", async () => {
    const database = postgresThat({ refuses: false }).database;
    const clickHouse = clickHouseThat({
      present: selfProvisioning.appOwnedRelations({ names: NAMES }),
      columns: LWQL_VIEW_CATALOG.flatMap((view) => view.columns.map((c) => c.name)).filter(
        (name) => name !== "Source",
      ),
      failingProbe: "collection",
    });
    const drift = await findLwqlAppOwnedDrift({ database, plan: clickHouse.plan });
    expect(drift.clickHouse).toContain("trace_metrics");

    await expect(
      convergeLwqlAccessModel({
        database,
        plan: clickHouse.plan,
        failOnError: true,
        only: { clickHouse: drift.clickHouse, postgres: [], isKeyMapMissing: false },
      }),
    ).rejects.toMatchObject({ type: LWQL_COLLECTION_UNCONFIRMED });

    expect(clickHouse.ran.some((s) => s.includes(`.${engineTable} (`))).toBe(false);
    expect(clickHouse.ran).toContainEqual(
      expect.stringMatching(/^CREATE OR REPLACE VIEW [^ .]+\.trace_metrics\n[\s\S]* AS `Source`/),
    );
  });
});

describe("findLwqlAppOwnedDrift", () => {
  const relations = selfProvisioning.appOwnedRelations({ names: NAMES });
  const approvedViews = selfProvisioning.approvedPostgresViews();
  const catalogColumns = LWQL_VIEW_CATALOG.flatMap((view) => view.columns.map((c) => c.name));

  const { request } = clickHouseThat().plan;
  const commentFor = (readerPassword: string) =>
    LangWatchQLPostgresMappingService.create().credentialComment({
      fingerprint: collectionBinding.credentialFingerprint({
        postgres: { endpoint: request.endpoint, readerPassword },
        schema: "public",
      }),
    });

  /**
   * Every app-owned object present, each with `columns` and stamped with `readerPassword`'s
   * fingerprint; a read of columns is answered too.
   */
  function presentWith({
    columns,
    postgresRead = true,
    scopedRead = true,
    readerPassword = READER_PASSWORD,
  }: {
    columns: string[];
    postgresRead?: boolean;
    /** False fails the scoped-reader read alone, after the shared reader's read succeeded. */
    scopedRead?: boolean;
    readerPassword?: string;
  }) {
    const comment = commentFor(readerPassword);
    const database: LwqlProvisioningDatabase = {
      ...postgresThat({ refuses: false }).database,
      $queryRawUnsafe: async (query: string) => {
        if (!postgresRead) throw Object.assign(new Error("connection refused"), { code: "P1001" });
        if (query.includes('"groupExists"')) {
          if (!scopedRead) throw Object.assign(new Error("connection reset"), { code: "P1017" });
          return scopedStateRows({ query, views: [], state: NO_GROUP });
        }
        return approvedViews.map((view) => ({ view, granted: true, columns }));
      },
    };
    const plan = {
      request,
      names: NAMES,
      schema: "public",
      openRepository: () =>
        ClickHouseLangWatchQLProvisioningRepository.create({
          statements: {
            command: async () => undefined,
            rows: async (sql: string) => {
              if (sql.includes("system.grants")) return [{ granted: 0 }];
              if (sql.includes("create_table_query")) return [];
              if (sql.includes("system.functions")) {
                return lwqlAppFunctionNames().map((name) => ({ name }));
              }
              if (sql.includes("system.columns")) {
                return relations.map((table) => ({ table, columns }));
              }
              return relations.map((name) => ({ name, comment }));
            },
            insert: async () => undefined,
          },
        }),
    };
    return findLwqlAppOwnedDrift({ database, plan });
  }

  /** @scenario "An older worker never rewrites a newer view for columns it does not declare" */
  it("finds no drift in objects holding a newer deploy's extra columns", async () => {
    expect(await presentWith({ columns: [...catalogColumns, "AddedByANewerDeploy"] })).toEqual({
      clickHouse: [],
      postgres: [],
      isKeyMapMissing: false,
    });
  });

  /** @scenario "The reconvergence check replaces a view a deploy left on an older definition" */
  it("names each view that lacks a column this worker's catalog declares, and the engine table under a PostgreSQL one", async () => {
    const drift = await presentWith({ columns: catalogColumns.filter((c) => c !== "Source") });
    const lacking = LWQL_VIEW_CATALOG.filter((view) =>
      view.columns.some((c) => c.name === "Source"),
    );

    expect(drift.clickHouse).toEqual([
      ...lacking.flatMap((view) => (view.postgres ? [view.sourceTable] : [])),
      ...lacking.map((view) => view.name),
      // A twin carries its base view's columns, so it lacks them too.
      ...flooredViewNames(lacking),
      ...traceIdsViewNames(lacking),
      ...windowedViewNames(lacking),
    ]);
    expect(drift.clickHouse).toContain("trace_metrics");
  });

  /** @scenario "The reconvergence check rebuilds an engine table built on other credentials" */
  it("names every engine table once the reader password has changed, and nothing else", async () => {
    const drift = await presentWith({
      columns: catalogColumns,
      readerPassword: "the-password-before-rotation",
    });

    expect(drift.clickHouse).toEqual(selfProvisioning.engineTablesIn({ only: undefined }));
    expect(drift.postgres).toEqual([]);
  });

  /** @scenario "The reconvergence check converges the app-owned LangWatchQL objects it finds missing" */
  it("reads an unreadable PostgreSQL as unknown, with a warning, never as a gap or as converged", async () => {
    const drift = await presentWith({ columns: catalogColumns, postgresRead: false });

    expect(drift.postgres).toBe("unknown");
    expect(logCalls).toContainEqual(
      expect.objectContaining({
        level: "warn",
        fields: expect.objectContaining({ code: "P1001" }),
      }),
    );
    expect(logCalls.map((call) => call.level)).not.toContain("error");
  });

  /** @scenario "The reconvergence check guards every scoped copy" */
  it("reads PostgreSQL as unknown when only the scoped-reader read fails", async () => {
    const drift = await presentWith({ columns: catalogColumns, scopedRead: false });

    expect(drift.postgres).toBe("unknown");
  });
});

describe("when the LangWatchQL reader may or may not read the trace removals (ADR-217 §4)", () => {
  const reading = removalsGrant.removalReadingViews({
    names: NAMES,
    sourceDatabase: NAMES.database,
  });
  const READS_REMOVALS = /^CREATE OR REPLACE VIEW .*trace_removals/s;
  /** Each view's body as the statements that ran last left it. */
  const viewBodies = (ran: readonly string[]) =>
    new Map(
      ran.flatMap((statement) => {
        const name = /^CREATE OR REPLACE VIEW [^ .]+\.([A-Za-z0-9_]+)/.exec(statement)?.[1];
        return name === undefined ? [] : [[name, statement] as const];
      }),
    );
  const deploy = (clickHouse: ReturnType<typeof clickHouseThat>) =>
    convergeLwqlAccessModel({
      database: postgresThat({ refuses: false }).database,
      plan: clickHouse.plan,
      failOnError: true,
    });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("keeps every view body off the removals while the reader lacks the grant", async () => {
    const clickHouse = clickHouseThat({ removalsGrant: "absent" });

    await deploy(clickHouse);

    const bodies = viewBodies(clickHouse.ran);
    expect(reading).toContain("traces");
    for (const name of reading) expect(bodies.get(name)).toBeDefined();
    expect(clickHouse.ran.filter((statement) => READS_REMOVALS.test(statement))).toEqual([]);
  });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("makes every trace-bearing view leave removed traces out once the reader holds the grant", async () => {
    const clickHouse = clickHouseThat({ removalsGrant: "held" });

    await deploy(clickHouse);

    const bodies = viewBodies(clickHouse.ran);
    for (const name of reading) expect(bodies.get(name)).toMatch(READS_REMOVALS);
  });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("replaces those views after the grant when a sql-mode deploy writes the grant itself", async () => {
    const clickHouse = clickHouseThat({ mode: "sql", removalsGrant: "written" });

    await deploy(clickHouse);

    const grantAt = clickHouse.ran.findIndex((statement) =>
      /^GRANT .*trace_removals/s.test(statement),
    );
    expect(grantAt).toBeGreaterThan(-1);
    const beforeGrant = clickHouse.ran.slice(0, grantAt);
    expect(beforeGrant.some((statement) => READS_REMOVALS.test(statement))).toBe(false);
    const bodies = viewBodies(clickHouse.ran.slice(grantAt));
    expect([...bodies.keys()].toSorted()).toEqual(reading.toSorted());
    for (const name of reading) expect(bodies.get(name)).toMatch(READS_REMOVALS);
  });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("names the views a later check replaces, on whichever side of the grant they are wrong", async () => {
    const driftWith = async ({
      removalsGrant,
      namingRemovals,
    }: {
      removalsGrant: "held" | "absent";
      namingRemovals: readonly string[];
    }) => {
      const clickHouse = clickHouseThat({
        present: selfProvisioning.appOwnedRelations({ names: NAMES }),
        columns: LWQL_VIEW_CATALOG.flatMap((view) => view.columns.map((c) => c.name)),
        removalsGrant,
        namingRemovals,
      });
      const drift = await findLwqlAppOwnedDrift({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
      });
      return drift.clickHouse.filter((name) => reading.includes(name)).toSorted();
    };
    const [first] = reading;
    if (first === undefined) throw new Error("no view reads the removals");

    expect(await driftWith({ removalsGrant: "held", namingRemovals: [] })).toEqual(
      reading.toSorted(),
    );
    expect(await driftWith({ removalsGrant: "held", namingRemovals: reading })).toEqual([]);
    expect(await driftWith({ removalsGrant: "absent", namingRemovals: [] })).toEqual([]);
    expect(await driftWith({ removalsGrant: "absent", namingRemovals: [first] })).toEqual([first]);
  });

  /** @scenario "LangWatch SQL stays readable until its reader may read the removals" */
  it("replaces only the views a check named, reading the removals once the grant shows", async () => {
    const clickHouse = clickHouseThat({ removalsGrant: "held" });

    await convergeLwqlAccessModel({
      database: postgresThat({ refuses: false }).database,
      plan: clickHouse.plan,
      failOnError: true,
      only: { clickHouse: reading, postgres: [], isKeyMapMissing: false },
    });

    const bodies = viewBodies(clickHouse.ran);
    expect([...bodies.keys()].toSorted()).toEqual(reading.toSorted());
    for (const name of reading) expect(bodies.get(name)).toMatch(READS_REMOVALS);
  });
});

describe("when a filled copy may or may not carry its mark on this server", () => {
  const filledJoins = LangWatchQLFilledJoinsService.create();
  const reading = filledJoins
    .filledJoins()
    .flatMap((join) =>
      filledJoins.readingViews({ names: NAMES, sourceDatabase: NAMES.database, table: join.table }),
    );
  const copies = filledJoins.filledJoins().map((join) => join.table);
  const readsCopy = (statement: string) =>
    statement.startsWith("CREATE OR REPLACE VIEW") &&
    copies.some((table) => statement.includes(`.${table}`));
  /** The views the statements that ran last created, each with whether its body reads a copy. */
  const copyReaders = (ran: readonly string[]) =>
    new Map(
      ran.flatMap((statement) => {
        const name = /^CREATE OR REPLACE VIEW [^ .]+\.([A-Za-z0-9_]+)/.exec(statement)?.[1];
        return name === undefined ? [] : [[name, readsCopy(statement)] as const];
      }),
    );
  const deploy = (clickHouse: ReturnType<typeof clickHouseThat>) =>
    convergeLwqlAccessModel({
      database: postgresThat({ refuses: false }).database,
      plan: clickHouse.plan,
      failOnError: true,
    });

  /** @scenario "coding_session_events reads the declarations copy once coding-agent marks it filled" */
  it("renders the copy body in every view that joins it once the copy is marked", async () => {
    const marked = clickHouseThat({ fillMark: "held" });
    const unmarked = clickHouseThat({ fillMark: "absent" });

    await deploy(marked);
    await deploy(unmarked);

    expect(reading).toContain("coding_session_events");
    const markedReaders = copyReaders(marked.ran);
    for (const name of reading) expect(markedReaders.get(name)).toBe(true);
    expect(unmarked.ran.filter(readsCopy)).toEqual([]);
  });

  /** @scenario "A copy's mark that cannot be read keeps coding_session_events on the session events" */
  it("warns and keeps every view on its original table when the mark cannot be read", async () => {
    const clickHouse = clickHouseThat({ fillMark: "unreadable" });

    await deploy(clickHouse);

    const readers = copyReaders(clickHouse.ran);
    for (const name of reading) expect(readers.get(name)).toBe(false);
    const warnings = logCalls.filter(
      (call) =>
        call.level === "warn" && String(call.message).includes("could not read a filled copy"),
    );
    expect(warnings).not.toEqual([]);
    const copy = new RegExp(`^(?:${copies.join("|")})$`);
    for (const call of warnings) {
      expect(call.fields).toEqual(expect.objectContaining({ table: expect.stringMatching(copy) }));
    }
  });

  /** @scenario "The next reconvergence switches coding_session_events once the copy is marked" */
  it("names a view still on the source table once the copy is marked", async () => {
    const present = selfProvisioning.appOwnedRelations({ names: NAMES });
    const driftWith = async ({
      fillMark,
      namingCopy,
    }: {
      fillMark: FillMark;
      namingCopy: readonly string[];
    }) => {
      const clickHouse = clickHouseThat({
        present,
        columns: LWQL_VIEW_CATALOG.flatMap((view) => view.columns.map((c) => c.name)),
        fillMark,
        namingCopy,
      });
      const drift = await findLwqlAppOwnedDrift({
        database: postgresThat({ refuses: false }).database,
        plan: clickHouse.plan,
      });
      return drift.clickHouse.filter((name) => reading.includes(name)).toSorted();
    };
    const [first] = reading;
    if (first === undefined) throw new Error("no view reads a filled copy");

    expect(present).toContain(first);
    expect(await driftWith({ fillMark: "held", namingCopy: [] })).toEqual(
      reading.filter((name) => present.includes(name)).toSorted(),
    );
    expect(await driftWith({ fillMark: "held", namingCopy: reading })).toEqual([]);
    expect(await driftWith({ fillMark: "absent", namingCopy: [] })).toEqual([]);
    expect(await driftWith({ fillMark: "absent", namingCopy: [first] })).toEqual([first]);
    expect(await driftWith({ fillMark: "unreadable", namingCopy: [] })).toEqual([]);
  });
});
