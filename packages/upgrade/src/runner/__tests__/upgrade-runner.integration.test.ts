/**
 * @vitest-environment node
 * @see specs/upgrade/upgrade-command.feature
 * @see specs/upgrade/release-manifests.feature
 * Requires LANGWATCH_TEST_DATABASE_URL. Every test gets its own Postgres schema; the schema applier
 * is a fake that writes `_prisma_migrations` rows and reports ClickHouse targets as told.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { ClickHouseError } from "@clickhouse/client";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readImageCodeSteps } from "../../gate/image-code-steps.ts";
import { inProcessUpgrade } from "../../gate/in-process-upgrade.ts";
import { assertCurrent } from "../../gate/serving-gate.ts";
import { upgradeGateOver } from "../../gate/serving-upgrade-gate.ts";
import { createLedgerTables, ledgerTables } from "../../ledger-tables.ts";
import { UpgradeLedgerRepository } from "../../ledger.repository.ts";
import type { ManifestStep, ReleaseManifest } from "../../manifest/manifest.ts";
import type { UpgradeClickHouse } from "../../ports.ts";
import {
  defineMigrationStep,
  isMigrationStep,
  type MigrationStep,
} from "../../step/migration-step.ts";
import { sqlReader } from "../image-upgrade.ts";
import type { UpgradeReadHint } from "../run-hint.ts";
import type { UpgradeRunPhase } from "../run-phases.ts";
import { UpgradeRunnerRepository } from "../runner-ledger.repository.ts";
import type {
  SchemaTargetReport,
  UpgradeReconciler,
  UpgradeSchemaApplier,
} from "../schema-applier.ts";
import type { UpgradeOutcome } from "../upgrade-outcome.ts";
import { createUpgradeRunner, type UpgradeRunnerOptions } from "../upgrade-runner.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

const step = (
  id: string,
  kind: ManifestStep["kind"],
  mode: ManifestStep["mode"] = "blocking",
): ManifestStep => ({ id, kind, mode, owner: null, description: `step ${id}` });

const MANIFESTS: ReleaseManifest[] = [
  {
    release: "3.20.1",
    previous: null,
    cutAt: "2026-10-02T09:39:24+02:00",
    steps: [
      step("prisma:20261001000000_base", "postgres-schema"),
      step("clickhouse:00001", "clickhouse-schema"),
    ],
  },
  {
    release: "3.21.0",
    previous: "3.20.1",
    cutAt: "2026-10-03T09:00:00+02:00",
    steps: [
      step("prisma:20261002000000_add", "postgres-schema"),
      step("clickhouse:00002", "clickhouse-schema"),
      step("dataset:copy-keys", "data"),
      step("identity:backfill", "tenant", "background"),
    ],
  },
  {
    release: "3.22.0",
    previous: "3.21.0",
    cutAt: "2026-10-04T09:00:00+02:00",
    steps: [step("trace:reindex", "data", "background")],
  },
];

let sequence = 0;
let scratch: { name: string; postgres: Pool; admin: Pool };

beforeEach(async () => {
  const name = `upgrade_runner_${Date.now().toString(36)}_${sequence++}`;
  const admin = new Pool({ connectionString: DB_URL, max: 1 });
  await admin.query(`CREATE SCHEMA "${name}"`);
  const postgres = new Pool({
    connectionString: DB_URL,
    max: 4,
    options: `-c search_path=${name},${name}_upgrade_ledger`,
  });
  await postgres.query(`CREATE TABLE "_prisma_migrations" (
    "migration_name" TEXT NOT NULL, "logs" TEXT, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "finished_at" TIMESTAMPTZ, "rolled_back_at" TIMESTAMPTZ)`);
  scratch = { name, postgres, admin };
});

afterEach(async () => {
  await scratch.postgres.end();
  await scratch.admin.query(
    `DROP SCHEMA IF EXISTS "${scratch.name}_upgrade_ledger", "${scratch.name}" CASCADE`,
  );
  await scratch.admin.end();
});

const shippedUpTo = (release: string) =>
  MANIFESTS.filter((manifest) => manifest.release <= release).flatMap((manifest) => manifest.steps);

/**
 * Applies shipped steps up to the release asked; `failOn` keeps its steps and reads unreadable.
 * Starts: `current` full, `holding` as given. Fails: `unreadableReads` that many reads,
 * `unreadableAfterApply` the read-back; `applyIgnores` skips `apply`, `unreported` the catch-up.
 */
function fakeApplier({
  release: imageRelease,
  targets = ["shared"],
  current = [],
  holding = {},
  failOn = [],
  unreadableReads = {},
  unreadableAfterApply = [],
  applyIgnores = [],
  unreported = [],
  failOnce = false,
  during,
  onRead,
}: {
  release: string;
  targets?: string[];
  current?: string[];
  holding?: Record<string, string[]>;
  failOn?: string[];
  unreadableReads?: Record<string, number>;
  unreadableAfterApply?: string[];
  applyIgnores?: string[];
  unreported?: string[];
  failOnce?: boolean;
  during?: () => Promise<void>;
  /** Runs, and is awaited, as each read of goose's history starts. */
  onRead?: () => void | Promise<void>;
}): UpgradeSchemaApplier & {
  calls: (string | null)[];
  catchUps: string[][];
  order: string[];
  asked: string[];
  reads: number;
} {
  const gooseUpTo = (release: string) =>
    shippedUpTo(release)
      .map((s) => s.id)
      .filter((id) => id.startsWith("clickhouse:"));
  const startsWith = (target: string) =>
    holding[target] ?? (current.includes(target) ? gooseUpTo(imageRelease) : []);
  const goose = new Map(targets.map((target) => [target, new Set(startsWith(target))]));
  const readsLeft = new Map(Object.entries(unreadableReads));
  let pendingFailure = failOnce;
  const order: string[] = [];
  const calls: (string | null)[] = [];
  const catchUps: string[][] = [];
  const asked: string[] = [];
  let reads = 0;
  const gooseOn = ({ target, upTo }: { target: string; upTo: string }): SchemaTargetReport => {
    const applied = goose.get(target) ?? new Set<string>();
    asked.push(target);
    const failing = failOn.includes(target);
    if (!failing) for (const id of gooseUpTo(upTo)) applied.add(id);
    const error = failing ? "Code: 210. Connection refused" : null;
    if (unreadableAfterApply.includes(target)) {
      const readError = "Code: 159. Timeout exceeded";
      return { engine: "clickhouse", target, ok: !failing, error, applied: null, readError };
    }
    return { engine: "clickhouse", target, ok: !failing, error, applied: new Set(applied) };
  };
  const readOne = ({ target, applied }: { target: string; applied: Set<string> }) => {
    if (failOn.includes(target)) {
      return { target, applied: null, error: "Code: 210. Connection refused" };
    }
    const left = readsLeft.get(target) ?? 0;
    if (left > 0) {
      readsLeft.set(target, left - 1);
      return { target, applied: null, error: "Code: 159. Timeout exceeded" };
    }
    return { target, applied: new Set(applied), error: null };
  };
  return {
    calls,
    catchUps,
    order,
    asked,
    get reads() {
      return reads;
    },
    async readClickHouseTargets({ skipTargets }) {
      reads++;
      await onRead?.();
      return [...goose]
        .filter(([target]) => !skipTargets?.has(target))
        .map(([target, applied]) => readOne({ target, applied }));
    },
    async catchUpClickHouse({ targets: behind }) {
      catchUps.push([...behind]);
      order.push("schema");
      return [...goose.keys()]
        .filter((target) => behind.has(target) && !unreported.includes(target))
        .map((target) => gooseOn({ target, upTo: imageRelease }));
    },
    async apply({ release, skipTargets }) {
      calls.push(release);
      order.push("schema");
      await during?.();
      if (pendingFailure) {
        pendingFailure = false;
        return [{ engine: "postgres", target: "postgres", ok: false, error: "connection reset" }];
      }
      const steps = shippedUpTo(release ?? imageRelease);
      for (const { id } of steps.filter((s) => s.id.startsWith("prisma:"))) {
        await scratch.postgres.query(
          `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
           SELECT $1::text, now() WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = $1::text)`,
          [id.slice("prisma:".length)],
        );
      }
      const reports: SchemaTargetReport[] = [
        { engine: "postgres", target: "postgres", ok: true, error: null },
      ];
      for (const target of goose.keys()) {
        if (skipTargets?.has(target) || applyIgnores.includes(target)) continue;
        reports.push(gooseOn({ target, upTo: release ?? imageRelease }));
      }
      return reports;
    },
  };
}

function runnerFor({
  release,
  applier,
  ...overrides
}: { release: string; applier: UpgradeSchemaApplier } & Partial<UpgradeRunnerOptions>) {
  return createUpgradeRunner({
    postgres: scratch.postgres,
    image: { release, steps: shippedUpTo(release) },
    releases: { manifests: MANIFESTS },
    applier,
    identity: { image: release, host: "pod-b" },
    log: { info: () => {}, warn: () => {} },
    lease: { ttlMs: 60_000, heartbeatMs: 10_000, waitMs: 2_000, pollMs: 50 },
    retry: { attempts: 1, backoffMs: 1 },
    readRetryMs: 1,
    ...overrides,
  });
}

const run = (runner: ReturnType<typeof createUpgradeRunner>) =>
  runner.run({ signal: new AbortController().signal });
const ledger = () => UpgradeLedgerRepository.create({ postgres: scratch.postgres });
const statusOf = async (id: string) =>
  (await ledger().findSteps()).find((s) => s.id === id)?.status;
const rowsOf = async (stepId: string) =>
  (await ledger().findTargets({ stepId })).map(({ target, status, lastError }) => ({
    target,
    status,
    lastError,
  }));

const INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS "Widget_key_key" ON "Widget" ("key");`;
const indexDefinition = async () =>
  (
    await scratch.postgres.query<{ definition: string }>(
      `SELECT indexdef AS definition FROM pg_indexes
        WHERE schemaname = current_schema() AND indexname = 'Widget_key_key'`,
    )
  ).rows[0]?.definition;

/** A "Widget" table with the operator's index, then a run whose pending folder makes INDEX_SQL. */
async function runOverPrebuilt({ index }: { index: string }) {
  await scratch.postgres.query(
    `CREATE TABLE "Widget" ("key" TEXT, "createdAt" TIMESTAMPTZ DEFAULT now())`,
  );
  await scratch.postgres.query(index);
  const before = await indexDefinition();
  const applier = fakeApplier({ release: "3.21.0" });
  const prismaSql = ({ folder }: { folder: string }) =>
    folder === "20261002000000_add" ? INDEX_SQL : null;
  const outcome = await run(runnerFor({ release: "3.21.0", applier, prismaSql }));
  return { outcome, applier, before, after: await indexDefinition() };
}

const ARCHIVE_DROP = "prisma:20261003000000_drop_old";
const ARCHIVE_MANIFESTS: ReleaseManifest[] = [
  ...MANIFESTS.slice(0, 2),
  {
    release: "3.22.0",
    previous: "3.21.0",
    cutAt: "2026-10-04T09:00:00+02:00",
    steps: [step(ARCHIVE_DROP, "postgres-schema")],
  },
];
const ARCHIVED_TABLE = "_retired_LegacyKey_3_22_0";
const rowsIn = async (table: string) =>
  Number(
    (await scratch.postgres.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${table}"`))
      .rows[0]?.n,
  );
/** Records each apply with the archive's rows at that moment, then drops the table. */
const dropping = (order: string[]): UpgradeSchemaApplier => ({
  async apply({ release }) {
    const { rows } = await scratch.postgres.query<{ found: boolean }>(
      `SELECT to_regclass('"${ARCHIVED_TABLE}"') IS NOT NULL AS found`,
    );
    order.push(
      `schema ${release} archive ${rows[0]?.found ? await rowsIn(ARCHIVED_TABLE) : "none"}`,
    );
    const ids = ARCHIVE_MANIFESTS.filter((m) => release === null || m.release <= release).flatMap(
      (m) => m.steps.map((s) => s.id),
    );
    for (const id of ids.filter((each) => each.startsWith("prisma:"))) {
      await scratch.postgres.query(
        `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
         SELECT $1::text, now() WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = $1::text)`,
        [id.slice("prisma:".length)],
      );
    }
    if (ids.includes(ARCHIVE_DROP))
      await scratch.postgres.query(`DROP TABLE IF EXISTS "LegacyKey"`);
    const goose = new Set(ids.filter((each) => each.startsWith("clickhouse:")));
    return [
      { engine: "postgres", target: "postgres", ok: true, error: null },
      { engine: "clickhouse", target: "shared", ok: true, error: null, applied: goose },
    ];
  },
});

describe.skipIf(!DB_URL)("the upgrade runner refreshing session views", () => {
  /** @scenario "The session view upgrade step triggers LangWatchQL reconciliation on worker startup" */
  it("admits the worker and records a failed LWQL task without repeating it on admission", async () => {
    const release = "3.20.1";
    const releases = { manifests: MANIFESTS.filter((manifest) => manifest.release === release) };
    const applier = fakeApplier({ release });
    expect(await run(runnerFor({ release, releases, applier }))).toMatchObject({ code: "done" });
    const schemaApplies = applier.calls.length;
    const step = readImageCodeSteps().find(
      ({ id }) => id === "analytics:reprovision-lwql-session-interval-views",
    );
    if (!step) throw new Error("the image does not declare the session view refresh step");
    const previousSteps = shippedUpTo(release);
    const commandDir = await mkdtemp(join(tmpdir(), "upgrade-lwql-command-"));
    const calls = join(commandDir, "calls");
    // Replace only the subprocess, recording its argv and simulating a provisioning failure.
    await writeFile(
      join(commandDir, "pnpm"),
      '#!/bin/sh\nprintf "%s\\n" "$@" >> "$LWQL_TASK_CALLS"\nexit 1\n',
      { mode: 0o700 },
    );
    let completed: Promise<UpgradeOutcome> | undefined;
    const upgrade = inProcessUpgrade({
      boot: (use) =>
        use({
          migrationSteps: (isStep) => {
            const declaration = defineMigrationStep({
              id: step.id,
              description: step.description,
              kind: "data",
              mode: "blocking",
              run: async () => ({}),
            });
            return isStep(declaration) ? [declaration] : [];
          },
          upcastReader: () => undefined,
          tasks: () => [],
          runListedWork: ({ work }) => work(),
        }),
      databaseUrl: "postgresql://localhost:1/unused",
      environment: { PATH: commandDir, LWQL_TASK_CALLS: calls },
      development: false,
      admitAtBlockingDone: true,
      run: ({ inputs, signal }) => {
        const runner = runnerFor({
          release,
          releases,
          applier,
          image: { release: null, steps: [...previousSteps, step] },
          codeSteps: inputs.steps.filter(isMigrationStep),
          ...(inputs.reconcilers === undefined ? {} : { reconcilers: inputs.reconcilers }),
          ...(inputs.onBlockingDone === undefined ? {} : { onBlockingDone: inputs.onBlockingDone }),
        });
        completed = runner.run({ signal });
        return completed;
      },
    });
    const gate = upgradeGateOver({
      role: "worker",
      postgres: scratch.postgres,
      close: async () => undefined,
      tree: {
        prismaFolders: ["20261001000000_base"],
        gooseFiles: ["00001_base.sql"],
        codeSteps: [step],
      },
      release: null,
      withClickHouse: true,
      processId: "test:session-view-upgrade",
      firstInstall: upgrade,
      wait: async () => {
        throw new Error("the worker should reach current without waiting");
      },
    });

    try {
      await expect(gate.admit()).resolves.toMatchObject({ admitted: true, outcome: "current" });
      expect(await completed).toMatchObject({
        code: "reconciler_failed",
        detail: { reconcilers: ["langwatchql"] },
      });
      expect(await statusOf(step.id)).toBe("done");
      expect(applier.calls).toHaveLength(schemaApplies);
      const upgrades = (await ledger().findRuns()).filter(({ kind }) => kind === "upgrade");
      expect(upgrades.map(({ outcome }) => outcome)).toEqual(["succeeded", "failed"]);
      await expect(gate.admit()).resolves.toMatchObject({ admitted: true, outcome: "current" });
      expect(await readFile(calls, "utf8")).toBe("--silent\ntask\nupgrade\nlwql-provision\n");
    } finally {
      await completed;
      await gate.release();
      await rm(commandDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!DB_URL)("the upgrade runner", () => {
  describe("when another runner holds a live lease", () => {
    /** @scenario "A second runner waits for the lease, then exits naming the holder" */
    it("waits up to its deadline, then exits 3 naming the holder, without applying anything", async () => {
      await createLedgerTables({ postgres: scratch.postgres });
      await ledger().acquireLease({
        name: "upgrade",
        owner: "pod-a:1",
        image: "3.20.1",
        host: "pod-a",
        ttlMs: 60_000,
      });
      const applier = fakeApplier({ release: "3.21.0" });
      const outcome = await run(
        runnerFor({
          release: "3.21.0",
          applier,
          lease: { ttlMs: 60_000, heartbeatMs: 10_000, waitMs: 300, pollMs: 50 },
        }),
      );
      expect(outcome).toMatchObject({
        exitCode: 3,
        code: "lease_not_acquired",
        detail: { holder: { owner: "pod-a:1", host: "pod-a", image: "3.20.1" } },
      });
      expect(applier.calls).toEqual([]);
    });
  });

  describe("when the holder's lease has expired", () => {
    /** @scenario "A dead holder's lease is taken over" */
    it("takes the lease over, completes, and releases it", async () => {
      await createLedgerTables({ postgres: scratch.postgres });
      await ledger().acquireLease({
        name: "upgrade",
        owner: "pod-a:1",
        image: "3.20.1",
        host: "pod-a",
        ttlMs: 1,
      });
      await sleep(20);
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }),
      );
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(
        await UpgradeRunnerRepository.create({ postgres: scratch.postgres }).findLease({
          name: "upgrade",
        }),
      ).toBeNull();
    });
  });

  describe("when the run outlasts the lease's lifetime", () => {
    /** @scenario "The lease is renewed on a heartbeat while the run is in progress" */
    it("renews the lease so no other runner can take it mid-run", async () => {
      let intruder: unknown = "not tried";
      const applier = fakeApplier({
        release: "3.21.0",
        during: async () => {
          await sleep(2_500);
          intruder = await ledger().acquireLease({
            name: "upgrade",
            owner: "x",
            image: "x",
            host: "x",
            ttlMs: 1_000,
          });
        },
      });
      const outcome = await run(
        runnerFor({
          release: "3.21.0",
          applier,
          lease: { ttlMs: 1_500, heartbeatMs: 100, waitMs: 1_000, pollMs: 50 },
        }),
      );
      expect(intruder).toBeNull();
      expect(outcome.code).toBe("done");
    });
  });

  describe("when _prisma_migrations holds a failed migration", () => {
    /**
     * @scenario "A failed Prisma migration is named with the resolve command before anything is applied"
     * @scenario "A failed Prisma migration the upgrade may not re-run stops with its repair command"
     */
    it("exits 1 naming the migration and the resolve command, before the applier runs", async () => {
      await scratch.postgres.query(
        `INSERT INTO "_prisma_migrations" ("migration_name", "logs") VALUES ('20261001000000_broken', 'boom')`,
      );
      const applier = fakeApplier({ release: "3.21.0" });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "failed_prisma_migration",
        detail: {
          migrations: ["20261001000000_broken"],
          command: "prisma migrate resolve --rolled-back 20261001000000_broken",
        },
      });
      expect(applier.calls).toEqual([]);
      expect(outcome.message).toContain("in packages/prisma-client with DATABASE_URL set");
      expect(outcome.message).toContain("runs the upgrade again by itself");
    });
  });

  describe("when the image declares two goose files on one step id", () => {
    /** @scenario "Two goose files sharing a numeric prefix are refused before the upgrade registers steps" */
    it("records the run failed naming the id and both files, and registers and applies nothing", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const shared = step("clickhouse:00125", "clickhouse-schema");
      const image = {
        release: "3.21.0",
        steps: [...shippedUpTo("3.21.0"), shared, shared],
        gooseFiles: ["00001_base.sql", "00002_add.sql", "00125_a.sql", "00125_b.sql"],
      };
      const message =
        "two migrations share step id clickhouse:00125: 00125_a.sql, 00125_b.sql; " +
        "renumber the one that has not been applied yet";

      const outcome = await run(runnerFor({ release: "3.21.0", applier, image }));

      expect(outcome).toMatchObject({ exitCode: 1, code: "failed", message });
      expect((await ledger().findRuns()).at(-1)).toMatchObject({
        kind: "upgrade",
        outcome: "failed",
        report: expect.objectContaining({
          code: "failed",
          error: message,
          step: "clickhouse:00125",
          files: ["00125_a.sql", "00125_b.sql"],
        }),
      });
      expect(await ledger().findSteps()).toEqual([]);
      expect(applier.calls).toEqual([]);
    });
  });

  describe("when a pending migration creates an index another index already holds the name of", () => {
    /** @scenario "A pre-built index that differs from a pending migration's stops the upgrade by name" */
    it("exits 1 naming the index, what it should be and what it is, and leaves it in place", async () => {
      const { outcome, applier, before, after } = await runOverPrebuilt({
        index: `CREATE INDEX "Widget_key_key" ON "Widget" ("createdAt")`,
      });
      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "prebuilt_index_differs",
        detail: {
          indexes: [
            expect.objectContaining({
              migration: "20261002000000_add",
              name: "Widget_key_key",
              table: "Widget",
              should: INDEX_SQL.slice(0, -1),
              is: expect.stringContaining('USING btree ("createdAt")'),
            }),
          ],
        },
      });
      expect(applier.calls).toEqual([]);
      expect(after).toBe(before);
    });

    /** @scenario "A pre-built index that matches a pending migration's passes" */
    it("exits 0 when the pre-built index has the migration's definition", async () => {
      const { outcome } = await runOverPrebuilt({
        index: `CREATE UNIQUE INDEX "Widget_key_key" ON "Widget" ("key")`,
      });
      expect(outcome.code).toBe("done");
    });
  });

  describe("when the installation is on a release older than every manifest", () => {
    /** @scenario "An installation on any older release rolls through every step to the image" */
    it("exits 0 and applies every shipped release up to the image", async () => {
      await createLedgerTables({ postgres: scratch.postgres });
      const old = await ledger().startRun({ kind: "upgrade" });
      await UpgradeRunnerRepository.create({ postgres: scratch.postgres }).recordRunPlan({
        runId: old.id,
        release: "3.16.0",
        plan: {},
      });
      await ledger().finishRun({ runId: old.id, outcome: "succeeded", report: {} });
      const applier = fakeApplier({ release: "3.21.0" });
      const copyKeys = defineMigrationStep({
        id: "dataset:copy-keys",
        kind: "data",
        mode: "blocking",
        description: "copies the keys",
        run: async () => ({ copied: 0 }),
      });
      const outcome = await run(runnerFor({ release: "3.21.0", applier, codeSteps: [copyKeys] }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toContain("3.21.0");
    });
  });

  describe("when the database is empty", () => {
    /** @scenario "A fresh install applies the schema and marks every non-schema step not-needed" */
    it("applies the schema once, records it done, and marks data and tenant steps not-needed", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome.code).toBe("done");
      expect(applier.calls).toHaveLength(1);
      for (const id of [
        "prisma:20261001000000_base",
        "prisma:20261002000000_add",
        "clickhouse:00001",
        "clickhouse:00002",
      ]) {
        expect(await statusOf(id)).toBe("done");
      }
      expect(await statusOf("dataset:copy-keys")).toBe("not-needed");
      expect(await statusOf("identity:backfill")).toBe("not-needed");
      expect((await ledger().findRuns()).at(-1)).toMatchObject({
        outcome: "succeeded",
        release: "3.21.0",
      });
    });
  });

  describe("when the database has no Prisma history", () => {
    /** @scenario "The ledger gets its own Postgres schema first, so Prisma's first deploy runs under the lease" */
    it("creates the ledger schema and lease before the schema applier runs, inside the lease", async () => {
      await scratch.postgres.query(`DROP TABLE "_prisma_migrations"`);
      const seen: { lease?: string | null; installationTables?: string[] } = {};
      const lines: string[] = [];
      const base = fakeApplier({ release: "3.21.0" });
      const applier: UpgradeSchemaApplier = {
        async apply(args) {
          const lease = await scratch.postgres.query<{ owner: string }>(
            `SELECT "owner" FROM "${scratch.name}_upgrade_ledger"."_langwatch_upgrade_lease"`,
          );
          const tables = await scratch.postgres.query<{ name: string }>(
            `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1`,
            [scratch.name],
          );
          seen.lease = lease.rows[0]?.owner ?? null;
          seen.installationTables = tables.rows.map((row) => row.name);
          await scratch.postgres.query(`CREATE TABLE "_prisma_migrations" (
            "migration_name" TEXT NOT NULL, "logs" TEXT, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
            "finished_at" TIMESTAMPTZ, "rolled_back_at" TIMESTAMPTZ)`);
          return base.apply(args);
        },
      };
      const log = { info: (message: string) => void lines.push(message), warn: () => {} };
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(seen.lease).toMatch(/^pod-b:/);
      expect(seen.installationTables).toEqual([]);
      expect(outcome.code).toBe("done");
      expect(await statusOf("dataset:copy-keys")).toBe("not-needed");
      expect(lines).toContainEqual(
        expect.stringMatching(
          new RegExp(`^upgrade ledger ready in Postgres schema ${scratch.name}_upgrade_ledger`),
        ),
      );
    });
  });

  describe("when the ledger schema cannot be created", () => {
    /** @scenario "A ledger that cannot be created fails the run naming the privilege it needs" */
    it("fails with schema_failed, names CREATE on the database and applies nothing", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const refusing = {
        query: async <Row extends object>(text: string, values?: unknown[]) => {
          if (text.startsWith("DO $ledger$"))
            throw new Error("permission denied for database langwatch");
          return scratch.postgres.query<Row>(text, values);
        },
      };
      const outcome = await run(runnerFor({ release: "3.21.0", applier, postgres: refusing }));
      expect(outcome.code).toBe("schema_failed");
      expect(outcome.message).toContain("needs CREATE on the database");
      expect(outcome.message).toContain("permission denied");
      expect(applier.calls).toEqual([]);
    });
  });

  describe("when the upgrade already ran", () => {
    /** @scenario "A second run is a no-op" */
    it("exits 0 without applying anything and changes no step row", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      await run(runnerFor({ release: "3.21.0", applier }));
      const before = await ledger().findSteps();
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome.code).toBe("done");
      expect(applier.calls).toHaveLength(1);
      expect(await ledger().findSteps()).toEqual(before);
    });
  });

  describe("when the next release declares a blocking data step", () => {
    /** @scenario "Blocking code steps run after their release's schema and save their checkpoint" */
    it("runs it after the schema and records its report", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const applier = fakeApplier({ release: "3.21.0" });
      const copyKeys: MigrationStep = defineMigrationStep({
        id: "dataset:copy-keys",
        kind: "data",
        mode: "blocking",
        description: "copies the keys",
        run: async () => {
          applier.order.push("step");
          return { copied: 3 };
        },
      });
      const outcome = await run(runnerFor({ release: "3.21.0", applier, codeSteps: [copyKeys] }));
      expect(outcome.code).toBe("done");
      expect(applier.order).toEqual(["schema", "step"]);
      const recorded = (await ledger().findSteps()).find((s) => s.id === "dataset:copy-keys");
      expect(recorded).toMatchObject({ status: "done", report: { copied: 3 }, release: "3.21.0" });
    });
  });

  describe("when the upgrade jumps two releases that each carry schema and a blocking step", () => {
    /** @scenario "A jump across two releases applies each release's schema, then its blocking steps, release by release" */
    it("applies the older release's schema and step before the newer release's", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const manifests: ReleaseManifest[] = [
        ...MANIFESTS.slice(0, 2),
        {
          release: "3.22.0",
          previous: "3.21.0",
          cutAt: "2026-10-04T09:00:00+02:00",
          steps: [
            step("prisma:20261003000000_more", "postgres-schema"),
            step("trace:rekey", "data"),
          ],
        },
      ];
      const upTo = (release: string) =>
        manifests.filter((m) => m.release <= release).flatMap((m) => m.steps.map((s) => s.id));
      const order: string[] = [];
      const applier: UpgradeSchemaApplier = {
        async apply({ release }) {
          order.push(`schema ${release}`);
          const ids = upTo(release ?? "3.22.0");
          for (const id of ids.filter((each) => each.startsWith("prisma:"))) {
            await scratch.postgres.query(
              `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
               SELECT $1::text, now() WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = $1::text)`,
              [id.slice("prisma:".length)],
            );
          }
          const goose = new Set(ids.filter((each) => each.startsWith("clickhouse:")));
          return [
            { engine: "postgres", target: "postgres", ok: true, error: null },
            { engine: "clickhouse", target: "shared", ok: true, error: null, applied: goose },
          ];
        },
      };
      const blocking = (id: string): MigrationStep =>
        defineMigrationStep({
          id,
          kind: "data",
          mode: "blocking",
          description: `runs ${id}`,
          run: async () => {
            order.push(`step ${id}`);
            return {};
          },
        });
      const outcome = await run(
        runnerFor({
          release: "3.22.0",
          applier,
          image: { release: "3.22.0", steps: manifests.flatMap((m) => m.steps) },
          releases: { manifests },
          codeSteps: [blocking("dataset:copy-keys"), blocking("trace:rekey")],
        }),
      );
      expect(outcome.code).toBe("done");
      expect(order).toEqual([
        "schema 3.21.0",
        "step dataset:copy-keys",
        "schema 3.22.0",
        "step trace:rekey",
      ]);
    });
  });

  describe("when the applier fails once without leaving a failed migration", () => {
    /** @scenario "A transient schema failure that left no failed migration is retried with backoff" */
    it("waits, retries and completes", async () => {
      const applier = fakeApplier({ release: "3.21.0", failOnce: true });
      const started = performance.now();
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier, retry: { attempts: 3, backoffMs: 100 } }),
      );
      expect(outcome.code).toBe("done");
      expect(applier.calls).toHaveLength(2);
      expect(performance.now() - started).toBeGreaterThanOrEqual(100);
    });
  });

  describe("when a reconciler fails", () => {
    /** @scenario "Reconcilers run last, and a failing one fails the run" */
    it("runs every reconciler after the schema and fails the run naming the failing one", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const reconcilers: UpgradeReconciler[] = [
        { name: "ttl", run: async () => void applier.order.push("ttl") },
        {
          name: "langwatchql",
          run: async () => {
            applier.order.push("langwatchql");
            throw new Error("provisioning refused");
          },
        },
      ];
      const outcome = await run(runnerFor({ release: "3.21.0", applier, reconcilers }));
      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "reconciler_failed",
        detail: { reconcilers: ["langwatchql"] },
      });
      expect(applier.order).toEqual(["schema", "ttl", "langwatchql"]);
      expect((await ledger().findRuns()).at(-1)?.outcome).toBe("failed");
    });
  });

  describe("when an older image runs the upgrade", () => {
    /** @scenario "Running an older image marks completed background steps pending again" */
    it("reopens the newer releases' done background steps", async () => {
      await run(runnerFor({ release: "3.22.0", applier: fakeApplier({ release: "3.22.0" }) }));
      const last = (await ledger().findRuns()).at(-1);
      await UpgradeRunnerRepository.create({ postgres: scratch.postgres }).setStatus({
        ids: ["trace:reindex"],
        status: "done",
        runId: last?.id ?? "",
      });
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }),
      );
      expect(outcome).toMatchObject({ code: "done", detail: { reopened: ["trace:reindex"] } });
      expect(await statusOf("trace:reindex")).toBe("pending");
    });
  });

  describe("when the upgrade loses its lease while a blocking step runs", () => {
    /** @scenario "A blocking step that returns after the upgrade lost its lease stays resumable" */
    it("records the step neither done nor failed, keeps its checkpoint and resumes it next run", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const resumedFrom: unknown[] = [];
      const copyKeys = (stealLease: boolean): MigrationStep =>
        defineMigrationStep({
          id: "dataset:copy-keys",
          kind: "data",
          mode: "blocking",
          description: "copies the keys",
          run: async ({ checkpoint, signal }) => {
            resumedFrom.push(checkpoint.resumeFrom);
            if (!stealLease) return { copied: 3 };
            await checkpoint.save({ report: { cursor: "key_7" } });
            await scratch.postgres.query(`UPDATE "_langwatch_upgrade_lease" SET "owner" = 'pod-x'`);
            while (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 10));
            return { copied: 1 };
          },
        });
      const lease = { ttlMs: 60_000, heartbeatMs: 20, waitMs: 2_000, pollMs: 50 };
      const lost = await run(
        runnerFor({
          release: "3.21.0",
          applier: fakeApplier({ release: "3.21.0" }),
          codeSteps: [copyKeys(true)],
          lease,
        }),
      );
      expect(lost.code).toBe("lease_lost");
      const left = (await ledger().findSteps()).find((s) => s.id === "dataset:copy-keys");
      expect(left).toMatchObject({ status: "running", report: { cursor: "key_7" } });

      await scratch.postgres.query(`DELETE FROM "_langwatch_upgrade_lease"`);
      const resumed = await run(
        runnerFor({
          release: "3.21.0",
          applier: fakeApplier({ release: "3.21.0" }),
          codeSteps: [copyKeys(false)],
        }),
      );
      expect(resumed.code).toBe("done");
      expect(resumedFrom).toEqual([null, { cursor: "key_7" }]);
      expect(await statusOf("dataset:copy-keys")).toBe("done");
    });
  });

  describe("when a blocking data step logs a line and then fails", () => {
    /** @scenario "A blocking step's log lines are kept with its attempt" */
    it("keeps the line and the failure on the step row, with the error redacted", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const failing = defineMigrationStep({
        id: "dataset:copy-keys",
        kind: "data",
        mode: "blocking",
        description: "copies the keys",
        run: async ({ log }) => {
          log.info("copied a page", { afterId: "key_3" });
          throw new Error("refused by postgres://lw:s3cretpass@db:5432/app");
        },
      });

      const outcome = await run(
        runnerFor({
          release: "3.21.0",
          applier: fakeApplier({ release: "3.21.0" }),
          codeSteps: [failing],
        }),
      );

      expect(outcome.code).not.toBe("done");
      const { rows } = await scratch.postgres.query<{ log_tail: string[]; last_error: string }>(
        `SELECT "log_tail", "last_error" FROM "_langwatch_upgrade_step" WHERE "id" = 'dataset:copy-keys'`,
      );
      const [row] = rows;
      expect(row?.log_tail.some((line) => line.includes("info copied a page"))).toBe(true);
      expect(row?.log_tail.at(-1)).toContain("warn blocking step failed");
      expect(JSON.stringify(row)).not.toContain("s3cretpass");
    });
  });

  describe("when a background step failed before this run", () => {
    /** @scenario "An upgrade run resets failed background steps to pending" */
    it("sets it pending in the preflight with its error and checkpoint kept", async () => {
      await run(runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }));
      const repository = UpgradeRunnerRepository.create({ postgres: scratch.postgres });
      await repository.saveReport({ id: "identity:backfill", report: { cursor: "org_9" } });
      await repository.setStatus({
        ids: ["identity:backfill"],
        status: "failed",
        runId: "background:worker-1",
        lastError: "lock timeout",
      });

      const outcome = await run(
        runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }),
      );

      expect(outcome.code).toBe("done");
      const row = (await ledger().findSteps()).find((s) => s.id === "identity:backfill");
      expect(row).toMatchObject({
        status: "pending",
        lastError: "lock timeout",
        report: { cursor: "org_9" },
      });
    });
  });

  describe("when a rollback reopens a done projection replay step and a done backfill", () => {
    /** @scenario "A rollback reopen keeps a projection replay step's cursor" */
    it("keeps the replay's cursor and clears the backfill's checkpoint", async () => {
      await run(runnerFor({ release: "3.22.0", applier: fakeApplier({ release: "3.22.0" }) }));
      const repository = UpgradeRunnerRepository.create({ postgres: scratch.postgres });
      const replayed = { lane: "trace:summary", replayedThrough: "2026-10-08T10:00:00.000Z" };
      await repository.setStatus({
        ids: ["trace:reindex"],
        status: "done",
        runId: "background:worker-1",
        report: replayed,
      });
      await repository.setStatus({
        ids: ["identity:backfill"],
        status: "done",
        runId: "background:worker-1",
        report: { cursor: "org_9" },
      });

      await repository.reopenDoneSteps({
        ids: ["trace:reindex", "identity:backfill"],
        reason: "reopened: rollback",
      });

      const rows = new Map((await ledger().findSteps()).map((row) => [row.id, row]));
      expect(rows.get("trace:reindex")).toMatchObject({ status: "pending", report: replayed });
      expect(rows.get("identity:backfill")).toMatchObject({ status: "pending", report: null });
    });
  });

  describe("when a run moves through its phases", () => {
    const phasesOf = async () =>
      ((await ledger().findRuns()).at(-1)?.report?.phases ?? []) as UpgradeRunPhase[];

    /** @scenario "A finished run's report carries its phases" */
    it("writes preflight, both schema phases and reconcile, each succeeded", async () => {
      await run(runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }));
      const phases = await phasesOf();
      expect(phases.map((phase) => phase.name)).toEqual([
        "preflight",
        "postgres-schema",
        "clickhouse-schema",
        "reconcile",
      ]);
      for (const phase of phases) {
        expect(phase).toMatchObject({ outcome: "succeeded" });
        expect(Date.parse(phase.finishedAt ?? "")).toBeGreaterThanOrEqual(
          Date.parse(phase.startedAt),
        );
      }
    });

    /** @scenario "A schema step recorded done carries the start and finish of its schema phase" */
    it("stamps each schema step row with its schema phase's start and finish", async () => {
      await run(runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }));
      const phases = await phasesOf();
      const rows = new Map((await ledger().findSteps()).map((row) => [row.id, row]));
      const timingOf = (name: string) => {
        const phase = phases.find((each) => each.name === name);
        return {
          startedAt: new Date(phase?.startedAt ?? 0),
          finishedAt: new Date(phase?.finishedAt ?? 0),
        };
      };
      expect(rows.get("prisma:20261001000000_base")).toMatchObject(timingOf("postgres-schema"));
      expect(rows.get("clickhouse:00001")).toMatchObject(timingOf("clickhouse-schema"));
    });

    /** @scenario "A run whose schema fails records the failed phase and no later one" */
    it("ends with a failed ClickHouse schema phase and records no reconcile", async () => {
      const applier = fakeApplier({ release: "3.20.1", failOn: ["shared"] });
      await run(runnerFor({ release: "3.20.1", applier }));
      const phases = await phasesOf();
      expect(phases.at(-1)).toMatchObject({ name: "clickhouse-schema", outcome: "failed" });
      expect(phases.find((phase) => phase.name === "postgres-schema")?.outcome).toBe("succeeded");
      expect(phases.some((phase) => phase.name === "reconcile")).toBe(false);
    });

    /** @scenario "A read hint is published at each phase change and at the finish" */
    it("publishes a hint as each phase starts and ends, then once at the finish", async () => {
      const hints: UpgradeReadHint[] = [];
      const outcome = await run(
        runnerFor({
          release: "3.21.0",
          applier: fakeApplier({ release: "3.21.0" }),
          hints: async (hint) => void hints.push(hint),
        }),
      );
      const moves = hints.map(({ phase, outcome: moved }) => `${phase ?? "run"}:${moved}`);
      expect(moves).toEqual([
        "preflight:running",
        "preflight:succeeded",
        "postgres-schema:running",
        "clickhouse-schema:running",
        "postgres-schema:succeeded",
        "clickhouse-schema:succeeded",
        "reconcile:running",
        "reconcile:succeeded",
        "run:succeeded",
      ]);
      for (const hint of hints)
        expect(hint).toMatchObject({ path: "upgrade.run", runId: outcome.runId });
    });

    /** @scenario "A hint that cannot be published does not fail the run" */
    it("succeeds and warns once per refused publish", async () => {
      const warnings: string[] = [];
      const outcome = await run(
        runnerFor({
          release: "3.21.0",
          applier: fakeApplier({ release: "3.21.0" }),
          hints: async () => {
            throw new Error("redis is down");
          },
          log: { info: () => {}, warn: (message) => void warnings.push(message) },
        }),
      );
      expect(outcome).toMatchObject({ code: "done", exitCode: 0 });
      expect(warnings.filter((message) => message.includes("read hint"))).toHaveLength(9);
    });
  });

  describe("when a jump crosses a release with a background step and an operator step", () => {
    const manifests: ReleaseManifest[] = [
      MANIFESTS[0]!,
      {
        ...MANIFESTS[1]!,
        steps: [...MANIFESTS[1]!.steps, step("identity:drop-legacy-key", "data", "operator")],
      },
      {
        release: "3.22.0",
        previous: "3.21.0",
        cutAt: "2026-10-04T09:00:00+02:00",
        steps: [step("prisma:20261003000000_add_more", "postgres-schema")],
      },
    ];
    const upTo = (release: string | null) =>
      manifests
        .filter((m) => release === null || m.release <= release)
        .flatMap((m) => m.steps.map((s) => s.id));
    const recording = (order: string[]): UpgradeSchemaApplier => ({
      async apply({ release }) {
        order.push(`schema ${release}`);
        for (const id of upTo(release).filter((each) => each.startsWith("prisma:"))) {
          await scratch.postgres.query(
            `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
             SELECT $1::text, now() WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = $1::text)`,
            [id.slice("prisma:".length)],
          );
        }
        const goose = new Set(upTo(release).filter((each) => each.startsWith("clickhouse:")));
        return [
          { engine: "postgres", target: "postgres", ok: true, error: null },
          { engine: "clickhouse", target: "shared", ok: true, error: null, applied: goose },
        ];
      },
    });
    const upgradeTo = ({ order }: { order: string[] }) =>
      run(
        runnerFor({
          release: "3.22.0",
          applier: recording(order),
          image: { release: "3.22.0", steps: manifests.flatMap((m) => m.steps) },
          releases: { manifests },
          codeSteps: [
            defineMigrationStep({
              id: "dataset:copy-keys",
              kind: "data",
              mode: "blocking",
              description: "copies the keys",
              run: async () => ({}),
            }),
            defineMigrationStep({
              id: "identity:backfill",
              kind: "data",
              mode: "background",
              description: "backfills identifiers",
              needsOldWritersGone: true,
              run: async () => {
                order.push("step identity:backfill");
                return {};
              },
            }),
            defineMigrationStep({
              id: "identity:drop-legacy-key",
              kind: "data",
              mode: "operator",
              description: "drops the legacy key once an operator confirms it is safe",
              run: async () => {
                order.push("step identity:drop-legacy-key");
                return {};
              },
            }),
          ],
        }),
      );

    let order: string[];
    let outcome: Awaited<ReturnType<typeof upgradeTo>>;

    beforeEach(async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      order = [];
      outcome = await upgradeTo({ order });
    });

    /** @scenario "An upgrade never runs a background step, even before a later release's schema" */
    it("applies both releases' schema and leaves the background step to the worker", async () => {
      expect(outcome.code).toBe("done");
      expect(order).toEqual(["schema 3.21.0", "schema 3.22.0"]);
      expect(await statusOf("identity:backfill")).toBe("pending");
    });

    /** @scenario "An operator step is registered pending and the upgrade never runs it" */
    it("records the operator step pending and never runs it", async () => {
      expect(outcome.code).toBe("done");
      expect(order).not.toContain("step identity:drop-legacy-key");
      expect(await statusOf("identity:drop-legacy-key")).toBe("pending");
    });
  });

  describe("when the image declares event upcasts", () => {
    const upcast = (storedEvents: number) => [
      { id: "upcast:entitlement:lw.usage.month_counted", storedEvents, report: {} },
    ];

    /** @scenario "An upgrade run records each declared event upcast in the ledger" */
    it("records each upcast as a background event-upcast step after the schema", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier, upcasts: async () => upcast(2) }),
      );
      expect(outcome.code).toBe("done");
      const step = (await ledger().findSteps()).find((s) => s.id === upcast(0)[0]?.id);
      expect(step).toMatchObject({ kind: "event-upcast", mode: "background", status: "pending" });
      await run(runnerFor({ release: "3.21.0", applier, upcasts: async () => upcast(0) }));
      expect(await statusOf("upcast:entitlement:lw.usage.month_counted")).toBe("done");
    });

    /** @scenario "An upgrade run that cannot count an upcast's stored events fails" */
    it("fails the run when the upcasts cannot be read", async () => {
      const applier = fakeApplier({ release: "3.21.0" });
      const upcasts = async () => {
        throw new Error("Code: 210. Connection refused");
      };
      const outcome = await run(runnerFor({ release: "3.21.0", applier, upcasts }));
      expect(outcome.code).toBe("failed");
      expect(outcome.message).toContain("Connection refused");
    });
  });

  describe("when a contract release archives a table it drops", () => {
    const upgradeTo = ({ order, table }: { order: string[]; table: string }) =>
      run(
        runnerFor({
          release: "3.22.0",
          applier: dropping(order),
          image: { release: "3.22.0", steps: ARCHIVE_MANIFESTS.flatMap((m) => m.steps) },
          releases: { manifests: ARCHIVE_MANIFESTS },
          archives: new Map([[ARCHIVE_DROP, [table]]]),
        }),
      );

    beforeEach(async () => {
      await run(runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }));
      await scratch.postgres.query(`CREATE TABLE "LegacyKey" ("id" TEXT PRIMARY KEY)`);
      await scratch.postgres.query(`INSERT INTO "LegacyKey" VALUES ('a'), ('b')`);
    });

    /** @scenario "An archived contract release applies its schema after the copy" */
    it("copies the table before the schema drops it, and a second run copies nothing", async () => {
      const order: string[] = [];
      const outcome = await upgradeTo({ order, table: "LegacyKey" });
      expect(outcome).toMatchObject({
        code: "done",
        detail: { archived: [{ table: "LegacyKey", archive: ARCHIVED_TABLE, rows: 2 }] },
      });
      expect(order).toEqual(["schema 3.22.0 archive 2"]);
      expect(await rowsIn(ARCHIVED_TABLE)).toBe(2);

      const again = await upgradeTo({ order: [], table: "LegacyKey" });
      expect(again).toMatchObject({ code: "done" });
      expect(again.detail).not.toMatchObject({ archived: [{}] });
      expect(await rowsIn(ARCHIVED_TABLE)).toBe(2);
    });

    /** @scenario "A failed archive fails the contract step and leaves the schema unapplied" */
    it("fails the contract step and never applies the schema", async () => {
      const order: string[] = [];
      const outcome = await upgradeTo({ order, table: `LegacyKey${"x".repeat(50)}` });
      expect(outcome).toMatchObject({
        code: "step_failed",
        detail: { step: ARCHIVE_DROP, error: "contract_archive_failed" },
      });
      expect(order).toEqual([]);
      expect(await statusOf(ARCHIVE_DROP)).toBe("failed");
      expect(await rowsIn("LegacyKey")).toBe(2);
    });
  });
  describe("when an earlier seed failed after recording its run", () => {
    /** @scenario "A seed cut after its run row is seeded again, never read as a fresh install" */
    it("seeds again from the tools' records and marks no data step not-needed", async () => {
      for (const name of ["20261001000000_base", "20261002000000_add"]) {
        await scratch.postgres.query(
          `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at") VALUES ($1, now())`,
          [name],
        );
      }
      const unreachable: UpgradeClickHouse = {
        queryRows: async () => {
          throw new Error("Code: 210. Connection refused");
        },
      };
      const gooseAt: UpgradeClickHouse = {
        queryRows: async (sql) =>
          JSON.parse(
            sql.includes("system.tables")
              ? `[{"present":1}]`
              : `[{"version_id":1,"is_applied":1},{"version_id":2,"is_applied":1}]`,
          ),
      };
      const applier = fakeApplier({ release: "3.22.0" });
      await run(runnerFor({ release: "3.22.0", applier, clickhouse: unreachable })).catch(
        () => null,
      );
      const copyKeys: MigrationStep = defineMigrationStep({
        id: "dataset:copy-keys",
        kind: "data",
        mode: "blocking",
        description: "copies the keys",
        run: async () => ({ copied: 0 }),
      });
      const outcome = await run(
        runnerFor({ release: "3.22.0", applier, clickhouse: gooseAt, codeSteps: [copyKeys] }),
      );
      expect(outcome.code).toBe("done");
      expect(await statusOf("dataset:copy-keys")).not.toBe("not-needed");
      const base = (await ledger().findSteps()).find((s) => s.id === "prisma:20261001000000_base");
      expect(base).toMatchObject({ status: "done", inferred: true });
    });
  });
});

describe.skipIf(!DB_URL)("the upgrade runner waiting for a busy ClickHouse", () => {
  /** Refuses the first read as busy, loses the lease during the wait, answers any later read. */
  function busyUntilLost({ lease }: { lease: AbortController }) {
    const query = vi
      .fn()
      .mockResolvedValue({ json: async () => [{ present: 1, version_id: 1, is_applied: 1 }] })
      .mockImplementationOnce(async () => {
        setTimeout(() => lease.abort(new Error("lease lost")), 20);
        throw new ClickHouseError({
          message: "Too many simultaneous queries. Maximum: 16.",
          code: "202",
          type: "TOO_MANY_SIMULTANEOUS_QUERIES",
        });
      });
    return { query, clickhouse: sqlReader({ client: { query } }) };
  }

  const upgradeRuns = async () =>
    (await ledger().findRuns()).filter((each) => each.kind === "upgrade");

  describe("when the lease is lost while the shared read waits", () => {
    /** @scenario "A run that loses its lease while a busy ClickHouse is waited for seeds nothing" */
    it.each([{ ledgerState: "empty" }, { ledgerState: "seeded" }])(
      "ends lease_lost and writes no step or run when the ledger is $ledgerState",
      async ({ ledgerState }) => {
        await createLedgerTables({ postgres: scratch.postgres });
        if (ledgerState === "seeded") {
          await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
        }
        await scratch.postgres.query(
          `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
           VALUES ('20261002000000_add', now())`,
        );
        const before = { steps: await ledger().findSteps(), runs: await upgradeRuns() };
        const lease = new AbortController();
        const { query, clickhouse } = busyUntilLost({ lease });
        const applier = fakeApplier({ release: "3.21.0" });

        const outcome = await runnerFor({ release: "3.21.0", applier, clickhouse }).run({
          signal: lease.signal,
        });

        expect(outcome).toMatchObject({ code: "lease_lost", exitCode: 1 });
        expect(query).toHaveBeenCalledTimes(1);
        expect({ steps: await ledger().findSteps(), runs: await upgradeRuns() }).toEqual(before);
        expect(applier.calls).toEqual([]);
      },
    );
  });

  describe("when the lease is lost while the last shared read is being answered", () => {
    it("ends lease_lost and writes no step or run", async () => {
      await scratch.postgres.query(
        `INSERT INTO "_prisma_migrations" ("migration_name", "finished_at")
         VALUES ('20261002000000_add', now())`,
      );
      const lease = new AbortController();
      const clickhouse: UpgradeClickHouse = {
        async queryRows<Row>() {
          lease.abort(new Error("lease lost"));
          return [] as Row[];
        },
      };
      const applier = fakeApplier({ release: "3.21.0" });

      const outcome = await runnerFor({ release: "3.21.0", applier, clickhouse }).run({
        signal: lease.signal,
      });

      expect(outcome).toMatchObject({ code: "lease_lost", exitCode: 1 });
      expect(await ledger().findSteps()).toEqual([]);
      expect(await upgradeRuns()).toEqual([]);
      expect(applier.calls).toEqual([]);
    });
  });
});

describe.skipIf(!DB_URL)("the upgrade runner on an unfinished or stale ledger", () => {
  describe("when the schema apply reports success but leaves an open schema step not done", () => {
    /** @scenario "A run whose schema apply left an open schema step not done fails with schema_failed naming it" */
    it("fails with schema_failed naming the step and records no succeeded run", async () => {
      const applier = fakeApplier({ release: "3.21.0", targets: [] });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ code: "schema_failed", exitCode: 1 });
      expect(outcome.message).toContain("clickhouse:00001");
      expect(outcome.message).toContain("no ClickHouse target was configured");
      expect(await statusOf("prisma:20261001000000_base")).toBe("done");
      expect(await statusOf("clickhouse:00001")).not.toBe("done");
      const upgrades = (await ledger().findRuns()).filter((r) => r.kind === "upgrade");
      expect(upgrades.map((r) => r.outcome)).toEqual(["failed"]);
    });
  });
});

describe.skipIf(!DB_URL)("the upgrade runner over a private ClickHouse target", () => {
  describe("when a private ClickHouse target fails", () => {
    /** @scenario "A failing private ClickHouse target is held while the release goes on" */
    it("finishes the shared target and the release, and holds only the private target", async () => {
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1"],
        failOn: ["private:org_1"],
      });
      const runner = runnerFor({
        release: "3.21.0",
        applier,
        retry: { attempts: 3, backoffMs: 1 },
      });
      const outcome = await run(runner);
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(await statusOf("clickhouse:00001")).toBe("done");
      expect(await statusOf("clickhouse:00002")).toBe("done");
      expect(await rowsOf("clickhouse:00001")).toEqual([
        { target: "private:org_1", status: "failed", lastError: "Code: 210. Connection refused" },
        { target: "shared", status: "done", lastError: null },
      ]);
      expect(await rowsOf("clickhouse:00002")).toEqual([
        { target: "private:org_1", status: "pending", lastError: null },
        { target: "shared", status: "done", lastError: null },
      ]);
      expect(applier.asked.filter((target) => target === "private:org_1")).toHaveLength(1);
      const blockingSteps = shippedUpTo("3.21.0")
        .filter((each) => each.mode === "blocking")
        .map((each) => each.id);
      const verdict = assertCurrent({
        ledger: { steps: await ledger().findSteps() },
        image: { release: "3.21.0", blockingSteps },
      });
      expect(verdict).toEqual({ admitted: true, outcome: "current" });
      expect(await runner.status()).toMatchObject({
        state: "needs-attention",
        reason: "failed-target",
        failedTargets: 1,
      });
    });

    /** @scenario "The upgrade fails when it cannot migrate a server only it can reach" */
    it("finishes the shared target and then fails, on the run's record too, for a server it administers", async () => {
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1", "private:org_2"],
        failOn: ["private:org_1", "private:org_2"],
      });
      const administeredTargets = new Set(["private:org_1"]);
      const outcome = await run(runnerFor({ release: "3.21.0", applier, administeredTargets }));

      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "schema_failed",
        message: expect.stringMatching(/target private:org_1, whose administrator/),
        detail: { heldTargets: ["private:org_1", "private:org_2"] },
      });
      expect(await rowsOf("clickhouse:00002")).toContainEqual({
        target: "shared",
        status: "done",
        lastError: null,
      });
      const upgrades = (await ledger().findRuns()).filter(({ kind }) => kind === "upgrade");
      expect(upgrades.map((each) => each.outcome)).toEqual(["failed"]);
    });

    /** @scenario "A held private ClickHouse target catches up on the next pass" */
    it("applies the private target's backlog once it answers, and the attention clears", async () => {
      const failOn = ["private:org_1"];
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1"],
        failOn,
      });
      await run(runnerFor({ release: "3.21.0", applier }));
      failOn.length = 0;
      const runner = runnerFor({ release: "3.21.0", applier });
      const outcome = await run(runner);
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_1", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
      expect(await ledger().findTargetsBehind()).toEqual([]);
      expect((await runner.status()).failedTargets).toBe(0);
    });

    /** @scenario "A held private ClickHouse target still down stays held and the pass succeeds" */
    it("leaves the rows held and the run succeeded", async () => {
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1"],
        failOn: ["private:org_1"],
      });
      await run(runnerFor({ release: "3.21.0", applier }));
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual(["3.21.0"]);
      expect(applier.catchUps).toEqual([["private:org_1"]]);
      expect((await rowsOf("clickhouse:00001"))[0]).toMatchObject({ status: "failed" });
    });
  });

  describe("when the shared ClickHouse target fails beside a private one", () => {
    /** @scenario "A failing shared ClickHouse target fails the run" */
    it("fails the step and the run, holding nothing", async () => {
      const applier = fakeApplier({
        release: "3.20.1",
        targets: ["shared", "private:org_1"],
        failOn: ["shared"],
      });
      const outcome = await run(runnerFor({ release: "3.20.1", applier }));
      expect(outcome).toMatchObject({ exitCode: 1, code: "schema_failed" });
      expect(await statusOf("clickhouse:00001")).toBe("failed");
      expect((await ledger().findRuns()).at(-1)?.outcome).toBe("failed");
    });
  });
});

/** What both suites over a ClickHouse server behind its ledger set up with. */
function behindLedgerHelpers() {
  const upgradedOnShared = () =>
    run(runnerFor({ release: "3.21.0", applier: fakeApplier({ release: "3.21.0" }) }));
  const copyKeys = defineMigrationStep({
    id: "dataset:copy-keys",
    kind: "data",
    mode: "blocking",
    description: "copies the keys",
    run: async () => ({ copied: 0 }),
  });
  const captured = () => {
    const lines: string[] = [];
    const log = {
      info: (message: string) => void lines.push(message),
      warn: (message: string) => void lines.push(message),
    };
    return { lines, log };
  };
  return { upgradedOnShared, copyKeys, captured };
}

describe.skipIf(!DB_URL)("the upgrade runner over a ClickHouse server behind its ledger", () => {
  const { upgradedOnShared, copyKeys, captured } = behindLedgerHelpers();
  const provisioning = ({ target, into }: { target: string; into: string[] }) => [
    { name: `langwatchql:${target}`, target, run: async () => void into.push(target) },
  ];

  describe("when a private route is added after the last upgrade", () => {
    /** @scenario "A private ClickHouse route added after the last upgrade is caught up before provisioning" */
    it("applies the image's ClickHouse steps on the route once, records its rows done, then provisions", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2"],
        current: ["shared"],
      });
      const reconcilers: UpgradeReconciler[] = [
        {
          name: "langwatchql:private:org_2",
          target: "private:org_2",
          run: async () => void applier.order.push("provision"),
        },
      ];
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, reconcilers, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["private:org_2"]]);
      expect(applier.asked).toEqual(["private:org_2"]);
      expect(applier.order).toEqual(["schema", "provision"]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_2", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
      expect(lines).toContain(
        "caught up ClickHouse target private:org_2: it holds no goose history",
      );
    });

    /** @scenario "A new private ClickHouse route that cannot be caught up is held and the run succeeds" */
    it("holds the route, skips its provisioning and exits 0 reporting the hold", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2"],
        current: ["shared"],
        failOn: ["private:org_2"],
      });
      const provisioned: string[] = [];
      const reconcilers = provisioning({ target: "private:org_2", into: provisioned });
      const runner = runnerFor({ release: "3.21.0", applier, reconcilers });
      const outcome = await run(runner);
      expect(outcome).toMatchObject({
        exitCode: 0,
        code: "done",
        detail: { heldTargets: ["private:org_2"] },
      });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["private:org_2"]]);
      expect(await rowsOf("clickhouse:00001")).toContainEqual({
        target: "private:org_2",
        status: "failed",
        lastError: "Code: 210. Connection refused",
      });
      expect(await rowsOf("clickhouse:00002")).toContainEqual({
        target: "private:org_2",
        status: "pending",
        lastError: null,
      });
      expect(provisioned).toEqual([]);
      expect(await runner.status()).toMatchObject({
        state: "needs-attention",
        reason: "failed-target",
        failedTargets: 1,
      });
    });
  });

  describe("when the shared ClickHouse is an empty server beside a current ledger", () => {
    /** @scenario "An empty shared ClickHouse server beside a current ledger is migrated again" */
    it("applies goose on the shared target and records its rows done", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({ release: "3.21.0" });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["shared"]]);
      expect(applier.asked).toEqual(["shared"]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([{ target: "shared", status: "done", lastError: null }]);
      }
      expect(lines).toContain("caught up ClickHouse target shared: it holds no goose history");
    });

    /** @scenario "An empty shared ClickHouse server that cannot be migrated fails the run" */
    it("fails the run with schema_failed naming the shared target, before any reconciler", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({ release: "3.21.0", failOn: ["shared"] });
      const provisioned: string[] = [];
      const reconcilers = provisioning({ target: "shared", into: provisioned });
      const outcome = await run(runnerFor({ release: "3.21.0", applier, reconcilers }));
      expect(outcome).toMatchObject({ exitCode: 1, code: "schema_failed" });
      expect(outcome.message).toContain("shared");
      expect(outcome.message).toContain(
        "behind because its goose history could not be read (Code: 210. Connection refused)",
      );
      expect(provisioned).toEqual([]);
      expect(await rowsOf("clickhouse:00001")).toEqual([
        { target: "shared", status: "failed", lastError: "Code: 210. Connection refused" },
      ]);
      expect((await ledger().findRuns()).at(-1)?.outcome).toBe("failed");
    });
  });

  describe("when the shared ClickHouse cannot be read but goose applies on it", () => {
    /** @scenario "A shared ClickHouse target that cannot be read is caught up by goose" */
    it("applies goose once, records its rows done and names the read's error", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        current: ["shared"],
        unreadableReads: { shared: 2 },
      });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["shared"]]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([{ target: "shared", status: "done", lastError: null }]);
      }
      const why = "its goose history could not be read (Code: 159. Timeout exceeded)";
      expect(lines).toContain(`caught up ClickHouse target shared: ${why}`);
    });
  });

  describe("when the shared ClickHouse holds only part of what the ledger counts done", () => {
    /** @scenario "A ClickHouse target missing some of the ledger's steps catches up only those" */
    it("names the missing step and rewrites only its row", async () => {
      await upgradedOnShared();
      const kept = await ledger().findTargets({ stepId: "clickhouse:00001" });
      const [before] = await ledger().findTargets({ stepId: "clickhouse:00002" });
      const applier = fakeApplier({
        release: "3.21.0",
        holding: { shared: ["clickhouse:00001"] },
      });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["shared"]]);
      expect(lines).toContain("caught up ClickHouse target shared: goose lacks clickhouse:00002");
      expect(await ledger().findTargets({ stepId: "clickhouse:00001" })).toEqual(kept);
      const [after] = await ledger().findTargets({ stepId: "clickhouse:00002" });
      expect(after).toMatchObject({ target: "shared", status: "done" });
      expect(after?.updatedAt).not.toEqual(before?.updatedAt);
    });
  });

  describe("when a held private target and a new private route are both behind", () => {
    /** @scenario "A held private ClickHouse target and a new route catch up in one apply" */
    it("applies once for both routes, records both done and says why each was behind", async () => {
      const first = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1"],
        failOn: ["private:org_1"],
      });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1", "private:org_2"],
        current: ["shared"],
      });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([["private:org_1", "private:org_2"]]);
      expect(applier.asked).toEqual(["private:org_1", "private:org_2"]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_1", status: "done", lastError: null },
          { target: "private:org_2", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
      expect(lines).toContain("caught up ClickHouse target private:org_1: an earlier run held it");
      expect(lines).toContain(
        "caught up ClickHouse target private:org_2: it holds no goose history",
      );
    });
  });

  describe("when a ClickHouse target's history read fails once", () => {
    /** @scenario "A ClickHouse target whose read fails once is read again before catching up" */
    it("reads it again, finds it current and runs no goose", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        current: ["shared"],
        unreadableReads: { shared: 1 },
      });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.reads).toBe(2);
      expect(applier.catchUps).toEqual([]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([{ target: "shared", status: "done", lastError: null }]);
      }
    });
  });

  describe("when goose applies on shared but its history cannot be read back", () => {
    /** @scenario "A shared target goose ran on but could not read back keeps its rows" */
    it("keeps its done rows, warns and exits 0", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        current: ["shared"],
        unreadableReads: { shared: 2 },
        unreadableAfterApply: ["shared"],
      });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.catchUps).toEqual([["shared"]]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([{ target: "shared", status: "done", lastError: null }]);
      }
      const what = "its history could not be read back, so its rows stay as they were";
      expect(lines).toContain(`goose applied on ClickHouse target shared, but ${what}`);
    });
  });

  describe("when a target is still behind after the plan applies a release", () => {
    /** @scenario "A target behind after the plan applies a release is caught up by goose" */
    it("runs goose on it through the catch-up call, not the plan's apply", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2"],
        holding: { shared: ["clickhouse:00001"] },
        applyIgnores: ["private:org_2"],
      });
      const outcome = await run(runnerFor({ release: "3.21.0", applier, codeSteps: [copyKeys] }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual(["3.21.0"]);
      expect(applier.catchUps).toEqual([["private:org_2"]]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_2", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
    });
  });

  describe("when the catch-up returns no report for a private target behind", () => {
    /** @scenario "A private ClickHouse target the catch-up returns no report for is held" */
    it("holds the route with the missing report as its error and exits 0", async () => {
      await upgradedOnShared();
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2"],
        current: ["shared"],
        unreported: ["private:org_2"],
      });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({
        exitCode: 0,
        code: "done",
        detail: { heldTargets: ["private:org_2"] },
      });
      expect(await rowsOf("clickhouse:00001")).toContainEqual({
        target: "private:org_2",
        status: "failed",
        lastError: "the ClickHouse catch-up returned no report for it",
      });
    });
  });

  describe("when a private route is added in a run that applies a release", () => {
    /** @scenario "A route added in a run applying a release gets rows for every goose step" */
    it("records every done step goose holds on the route, not only the release's", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2"],
        holding: { shared: ["clickhouse:00001"] },
      });
      const { lines, log } = captured();
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier, log, codeSteps: [copyKeys] }),
      );
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.calls).toEqual(["3.21.0"]);
      expect(applier.catchUps).toEqual([]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_2", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
      expect(lines).toContain(
        "recorded 1 step goose already holds on ClickHouse target private:org_2",
      );
    });
  });

  describe("when the lease is lost while goose's history is read", () => {
    /** @scenario "A run that loses its lease reading goose's history writes no target rows" */
    it("ends lease_lost, runs no goose and leaves every target row as it was", async () => {
      await upgradedOnShared();
      const before = await ledger().findClickHouseTargets();
      const lease = new AbortController();
      const applier = fakeApplier({
        release: "3.21.0",
        current: ["shared"],
        unreadableReads: { shared: 2 },
        onRead: () => lease.abort(),
      });
      const outcome = await runnerFor({ release: "3.21.0", applier }).run({
        signal: lease.signal,
      });
      expect(outcome.code).toBe("lease_lost");
      expect(applier.catchUps).toEqual([]);
      expect(await ledger().findClickHouseTargets()).toEqual(before);
    });
  });

  describe("when a held private route is removed from the config", () => {
    /** @scenario "A private route removed from the config is not caught up or held" */
    it("leaves its rows as they are, holds nothing and exits 0", async () => {
      const first = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1"],
        failOn: ["private:org_1"],
      });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const removed = async () =>
        (await ledger().findClickHouseTargets()).filter((row) => row.target === "private:org_1");
      const before = await removed();
      const applier = fakeApplier({ release: "3.21.0", current: ["shared"] });
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(outcome.detail).not.toHaveProperty("heldTargets");
      expect(applier.catchUps).toEqual([]);
      expect(before.length).toBeGreaterThan(0);
      expect(await removed()).toEqual(before);
    });
  });
});

describe.skipIf(!DB_URL)("the upgrade runner catching up after a failed or lost run", () => {
  const { upgradedOnShared, copyKeys, captured } = behindLedgerHelpers();

  describe("when targets a failed catch-up reset read current again", () => {
    /** @scenario "Rows a failed catch-up reset turn done once their targets read current" */
    it("rewrites every row done from the reads and exits 0", async () => {
      await upgradedOnShared();
      const targets = ["shared", "private:org_1"];
      const failing = fakeApplier({ release: "3.21.0", targets, failOn: targets });
      const failed = await run(runnerFor({ release: "3.21.0", applier: failing }));
      expect(failed).toMatchObject({ code: "schema_failed", exitCode: 1 });
      expect(await rowsOf("clickhouse:00001")).toContainEqual(
        expect.objectContaining({ target: "shared", status: "failed" }),
      );
      const applier = fakeApplier({ release: "3.21.0", targets, current: targets });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.catchUps).toEqual([]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toEqual([
          { target: "private:org_1", status: "done", lastError: null },
          { target: "shared", status: "done", lastError: null },
        ]);
      }
      for (const target of ["shared", "private:org_1"]) {
        expect(lines).toContain(
          `recorded 2 steps goose already holds on ClickHouse target ${target}`,
        );
      }
    });
  });

  describe("when a release's goose succeeds but a route's history cannot be read back", () => {
    /** @scenario "A release whose goose read-back fails on a route still succeeds" */
    it("leaves the route's rows alone, warns, records them on the next read", async () => {
      const targets = ["shared", "private:org_1"];
      const installing = fakeApplier({ release: "3.20.1", targets });
      await run(runnerFor({ release: "3.20.1", applier: installing }));
      const applier = fakeApplier({
        release: "3.21.0",
        targets,
        holding: { shared: ["clickhouse:00001"], "private:org_1": ["clickhouse:00001"] },
        unreadableAfterApply: ["private:org_1"],
      });
      const { lines, log } = captured();
      const outcome = await run(
        runnerFor({ release: "3.21.0", applier, log, codeSteps: [copyKeys] }),
      );
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(await statusOf("clickhouse:00002")).toBe("done");
      const what = "its history could not be read back, so its rows stay as they were";
      expect(lines).toContain(`goose applied on ClickHouse target private:org_1, but ${what}`);
      expect(lines).toContain(
        "recorded 1 step goose already holds on ClickHouse target private:org_1",
      );
      expect(await rowsOf("clickhouse:00002")).toEqual([
        { target: "private:org_1", status: "done", lastError: null },
        { target: "shared", status: "done", lastError: null },
      ]);
    });
  });

  describe("when the lease is lost while a release applies", () => {
    /** @scenario "A run that loses its lease during a release's apply writes no target rows" */
    it("ends lease_lost and leaves every target row as it was", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const before = await ledger().findClickHouseTargets();
      const lease = new AbortController();
      const applier = fakeApplier({
        release: "3.21.0",
        holding: { shared: ["clickhouse:00001"] },
        during: async () => lease.abort(),
      });
      const outcome = await runnerFor({ release: "3.21.0", applier, codeSteps: [copyKeys] }).run({
        signal: lease.signal,
      });
      expect(outcome.code).toBe("lease_lost");
      expect(applier.catchUps).toEqual([]);
      expect(await ledger().findClickHouseTargets()).toEqual(before);
    });
  });

  describe("when the lease is lost part-way through the catch-up's writes", () => {
    const abortingOn = ({ line, lease }: { line: string; lease: AbortController }) => ({
      info: (message: string) => {
        if (message === line) lease.abort();
      },
      warn: () => {},
    });

    /** @scenario "A catch-up that loses its lease part-way writes no further target's rows" */
    it("writes no rows for the targets after the one it was on", async () => {
      await upgradedOnShared();
      const lease = new AbortController();
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_1", "private:org_2"],
        current: ["shared"],
      });
      const line = "caught up ClickHouse target private:org_1: it holds no goose history";
      const log = abortingOn({ line, lease });
      const outcome = await runnerFor({ release: "3.21.0", applier, log }).run({
        signal: lease.signal,
      });
      expect(outcome.code).toBe("lease_lost");
      const targets = (await rowsOf("clickhouse:00001")).map((row) => row.target);
      expect(targets).toEqual(["private:org_1", "shared"]);
    });

    /** @scenario "Recording held steps that loses its lease writes no further target's rows" */
    it("records no rows for the targets after the one it was on", async () => {
      await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
      const lease = new AbortController();
      const applier = fakeApplier({
        release: "3.21.0",
        targets: ["shared", "private:org_2", "private:org_3"],
        holding: { shared: ["clickhouse:00001"] },
      });
      const line = "recorded 1 step goose already holds on ClickHouse target private:org_2";
      const log = abortingOn({ line, lease });
      const outcome = await runnerFor({
        release: "3.21.0",
        applier,
        log,
        codeSteps: [copyKeys],
      }).run({ signal: lease.signal });
      expect(outcome.code).toBe("lease_lost");
      const targets = (await rowsOf("clickhouse:00001")).map((row) => row.target);
      expect(targets).toEqual(["private:org_2", "shared"]);
    });
  });

  describe("when the applier cannot read goose's history", () => {
    /** @scenario "A route an earlier run held is caught up by an applier that cannot read goose" */
    it("still catches up the held route from the ledger's rows", async () => {
      const targets = ["shared", "private:org_1"];
      const first = fakeApplier({ release: "3.21.0", targets, failOn: ["private:org_1"] });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const fake = fakeApplier({ release: "3.21.0", targets, current: ["shared"] });
      const applier = { ...fake, readClickHouseTargets: undefined };
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(fake.catchUps).toEqual([["private:org_1"]]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toContainEqual({
          target: "private:org_1",
          status: "done",
          lastError: null,
        });
      }
    });
  });

  describe("when the applier can only apply", () => {
    /** @scenario "A route an earlier run held is caught up by an applier that can only apply" */
    it("catches up the held route with one apply of every step", async () => {
      const targets = ["shared", "private:org_1"];
      const first = fakeApplier({ release: "3.21.0", targets, failOn: ["private:org_1"] });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const fake = fakeApplier({ release: "3.21.0", targets, current: ["shared"] });
      const applier: UpgradeSchemaApplier = { apply: (args) => fake.apply(args) };
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(fake.calls).toEqual([null]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toContainEqual({
          target: "private:org_1",
          status: "done",
          lastError: null,
        });
      }
    });
  });

  describe("when a route an earlier run held reads current again", () => {
    /** @scenario "A held route that reads current again is recorded without running goose" */
    it("runs no goose on it and records its rows done", async () => {
      const targets = ["shared", "private:org_1"];
      const first = fakeApplier({ release: "3.21.0", targets, failOn: ["private:org_1"] });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const applier = fakeApplier({ release: "3.21.0", targets, current: targets });
      const { lines, log } = captured();
      const outcome = await run(runnerFor({ release: "3.21.0", applier, log }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.catchUps).toEqual([]);
      expect(applier.asked).toEqual([]);
      for (const id of ["clickhouse:00001", "clickhouse:00002"]) {
        expect(await rowsOf(id)).toContainEqual({
          target: "private:org_1",
          status: "done",
          lastError: null,
        });
      }
      expect(lines).toContain(
        "recorded 2 steps goose already holds on ClickHouse target private:org_1",
      );
      expect(await ledger().findTargetsBehind()).toEqual([]);
    });
  });

  describe("when every configured ClickHouse target holds what the ledger counts done", () => {
    /** @scenario "A current installation applies nothing to its ClickHouse targets" */
    it("reads each target's goose history and applies nothing", async () => {
      const applier = fakeApplier({ release: "3.21.0", targets: ["shared", "private:org_1"] });
      await run(runnerFor({ release: "3.21.0", applier }));
      const outcome = await run(runnerFor({ release: "3.21.0", applier }));
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(applier.reads).toBe(2);
      expect(applier.calls).toEqual(["3.21.0"]);
      expect(applier.catchUps).toEqual([]);
    });
  });
});

describe.skipIf(!DB_URL)("the upgrade runner reading goose's history back", () => {
  const { copyKeys, captured } = behindLedgerHelpers();
  /** Installs 3.20.1, then applies 3.21.0 with goose's read-back on shared failing. */
  const applyUnreadOnShared = async ({ failedReads }: { failedReads: number }) => {
    await run(runnerFor({ release: "3.20.1", applier: fakeApplier({ release: "3.20.1" }) }));
    const applier = fakeApplier({
      release: "3.21.0",
      holding: { shared: ["clickhouse:00001"] },
      unreadableAfterApply: ["shared"],
      unreadableReads: { shared: failedReads },
    });
    const { lines, log } = captured();
    const runner = runnerFor({ release: "3.21.0", applier, log, codeSteps: [copyKeys] });
    return { outcome: await run(runner), lines };
  };

  describe("when a release's goose read-back on shared fails once", () => {
    /** @scenario "A release whose goose read-back fails once on shared reads it again" */
    it("reads shared again, records its rows done and exits 0", async () => {
      const { outcome } = await applyUnreadOnShared({ failedReads: 0 });
      expect(outcome).toMatchObject({ exitCode: 0, code: "done" });
      expect(await statusOf("clickhouse:00002")).toBe("done");
      expect(await rowsOf("clickhouse:00002")).toEqual([
        { target: "shared", status: "done", lastError: null },
      ]);
    });
  });

  describe("when a release's goose read-back on shared fails twice", () => {
    /** @scenario "A release whose goose read-back fails twice on shared fails the run" */
    it("ends schema_failed, naming the read's error in the message, rows and log", async () => {
      const { outcome, lines } = await applyUnreadOnShared({ failedReads: 1 });
      expect(outcome).toMatchObject({ code: "schema_failed", exitCode: 1 });
      expect(outcome.message).toContain("goose's history on shared could not be read back");
      expect(outcome.message).toContain("Code: 159. Timeout exceeded");
      expect(await statusOf("clickhouse:00002")).not.toBe("done");
      const lastError =
        "goose's history on shared could not be read back (Code: 159. Timeout exceeded)";
      expect(await rowsOf("clickhouse:00002")).toEqual([
        { target: "shared", status: "pending", lastError },
      ]);
      expect(lines).toContain(`goose applied on ClickHouse target shared, but ${lastError}`);
    });
  });

  describe("when goose holds a step an earlier run held whose own status is not done", () => {
    /** @scenario "A held route's step goose holds is recorded done whatever the step's status" */
    it("records the route's row done and runs no goose", async () => {
      const targets = ["shared", "private:org_1"];
      const first = fakeApplier({ release: "3.21.0", targets, failOn: ["private:org_1"] });
      await run(runnerFor({ release: "3.21.0", applier: first }));
      const failStep = async () => {
        const runId = (await ledger().findRuns()).at(-1)?.id ?? "";
        const repository = UpgradeRunnerRepository.create({ postgres: scratch.postgres });
        await repository.setStatus({ ids: ["clickhouse:00002"], status: "failed", runId });
      };
      const applier = fakeApplier({
        release: "3.21.0",
        targets,
        current: targets,
        onRead: failStep,
      });
      await run(runnerFor({ release: "3.21.0", applier }));
      expect(await statusOf("clickhouse:00002")).toBe("failed");
      expect(applier.calls).toEqual([]);
      expect(applier.catchUps).toEqual([]);
      expect(applier.asked).toEqual([]);
      expect(await rowsOf("clickhouse:00002")).toContainEqual({
        target: "private:org_1",
        status: "done",
        lastError: null,
      });
    });
  });
});

describe("the reconcilers of an upgrade after another", () => {
  /** @scenario "A reconciler is told that a rollout ended, unless the upgrade before it failed" */
  it("are told of a rollout an hour after a success, not after a failure or on a first run", async () => {
    const told: (boolean | undefined)[] = [];
    let isFailing = false;
    const reconciler: UpgradeReconciler = {
      name: "app-user",
      run: async ({ isRolledOut }) => {
        told.push(isRolledOut);
        if (isFailing) throw new Error("refused");
      },
    };
    const applier = fakeApplier({ release: "3.21.0" });
    const upgradeAnHourLater = async () => {
      await run(runnerFor({ release: "3.21.0", applier, reconcilers: [reconciler] }));
      const { run: runs } = await ledgerTables({ postgres: scratch.postgres });
      await scratch.postgres.query(
        `UPDATE ${runs} SET "started_at" = "started_at" - interval '61 minutes',
          "finished_at" = "finished_at" - interval '61 minutes'`,
      );
    };

    await upgradeAnHourLater();
    isFailing = true;
    await upgradeAnHourLater();
    isFailing = false;
    await upgradeAnHourLater();

    expect(told).toEqual([false, true, false]);
  });
});
