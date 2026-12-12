/**
 * @vitest-environment node
 * @see specs/upgrade/upgrade-e2e.feature and specs/upgrade/upgrade-logging.feature
 * Needs LANGWATCH_TEST_DATABASE_URL and _CLICKHOUSE_URL; real prisma and goose, own databases.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { type ClickHouseClient, ClickHouseError, createClient } from "@clickhouse/client";
import { storesOwner } from "@langwatch/process-stores/config";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { Pool } from "pg";
import { describe, expect, it, type TestContext } from "vitest";

import { servingUpgradeGate } from "../gate/serving-upgrade-gate.ts";
import { createUpgradeGate } from "../gate/upgrade-gate.service.ts";
import { UpgradeLedgerRepository } from "../ledger.repository.ts";
import type { ManifestStep, ReleaseManifest } from "../manifest/manifest.ts";
import type { UpgradeClickHouse } from "../ports.ts";
import { readClickHouseTargets, sqlReader } from "../runner/image-upgrade.ts";
import { UpgradeRunnerRepository } from "../runner/runner-ledger.repository.ts";
import {
  gooseAppliedStepIds,
  type SchemaTargetReport,
  type UpgradeSchemaApplier,
} from "../runner/schema-applier.ts";
import { createUpgradeRunner, type UpgradeRunnerOptions } from "../runner/upgrade-runner.ts";
import { createServingRoster } from "../serving-roster/serving-roster.service.ts";
import { defineMigrationStep, type MigrationStep } from "../step/migration-step.ts";
import {
  applyRelease,
  gooseUpToVersion,
  type ReleaseApplyReport,
  type StepTargetReport,
} from "../stepping/apply-release.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const CH_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const REPO_GOOSE = fileURLToPath(new URL("../../../../.bin/goose/goose", import.meta.url));
const GOOSE = existsSync(REPO_GOOSE) ? REPO_GOOSE : "goose";
const ENVIRONMENT = { PATH: process.env.PATH, HOME: process.env.HOME };
/** Set when the test URL carries no password (trust auth); a URL with one keeps it, as CI's. */
const PASSWORD = "e2e-pw-7731";
const HOSTILE = `x'); DROP TABLE "_langwatch_upgrade_run"; --`;

type Release = { release: string; prisma: Record<string, string>; goose: Record<string, string> };

const FIXTURE: Release[] = [
  {
    release: "3.20.1",
    prisma: { "20260101000000_create_alpha": 'CREATE TABLE "Alpha" ("id" TEXT PRIMARY KEY);' },
    goose: {
      "00001": "CREATE TABLE IF NOT EXISTS alpha_events (id String) ENGINE = MergeTree ORDER BY id",
    },
  },
  {
    release: "3.21.0",
    prisma: { "20260102000000_add_alpha_note": 'ALTER TABLE "Alpha" ADD COLUMN "note" TEXT;' },
    goose: { "00002": "ALTER TABLE alpha_events ADD COLUMN IF NOT EXISTS note String DEFAULT ''" },
  },
];

const step = (
  id: string,
  kind: ManifestStep["kind"],
  mode: ManifestStep["mode"],
  description = `step ${id}`,
): ManifestStep => ({
  id,
  kind,
  mode,
  owner: null,
  description,
});

function manifests({ hostile = false }: { hostile?: boolean } = {}): ReleaseManifest[] {
  const schemaSteps = (release: Release) => [
    ...Object.keys(release.prisma).map((name) =>
      step(`prisma:${name}`, "postgres-schema", "blocking"),
    ),
    ...Object.keys(release.goose).map((version) =>
      step(`clickhouse:${version}`, "clickhouse-schema", "blocking"),
    ),
  ];
  const [base, next] = FIXTURE as [Release, Release];
  return [
    {
      release: base.release,
      previous: null,
      cutAt: "2026-10-01T09:00:00+02:00",
      steps: schemaSteps(base),
    },
    {
      release: next.release,
      previous: base.release,
      cutAt: "2026-10-02T09:00:00+02:00",
      steps: [
        ...schemaSteps(next),
        step("dataset:copy-notes", "data", "blocking", hostile ? HOSTILE : "copies the notes"),
        ...(hostile ? [step(`dataset:${HOSTILE}`, "data", "background", HOSTILE)] : []),
      ],
    },
  ];
}

type Line = { level: "info" | "warn"; message: string; fields: Record<string, unknown> };

let sequence = 0;

type Scratch = {
  name: string;
  dir: string;
  postgresUrl: string;
  password: string;
  postgres: Pool;
  admin: Pool;
  clickhouse: ClickHouseClient;
  root: ClickHouseClient;
};

const scratches = new AsyncLocalStorage<Scratch>();

/** The scratch databases and folder of the test this code runs for. */
function scratch(): Scratch {
  const current = scratches.getStore();
  if (!current) throw new Error("No scratch database: run the test body through inScratch");
  return current;
}

async function openScratch(): Promise<Scratch> {
  const name = `upgrade_e2e_${Date.now().toString(36)}_${sequence++}`;
  const admin = new Pool({ connectionString: DB_URL, max: 1 });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(DB_URL ?? "");
  url.pathname = `/${name}`;
  if (!url.password) url.password = PASSWORD;
  const root = createClient({ url: CH_URL });
  await root.command({ query: `CREATE DATABASE ${name}` });
  const dir = await mkdtemp(join(tmpdir(), "upgrade-e2e-"));
  await mkdir(join(dir, "goose"));
  for (const release of FIXTURE) {
    for (const [folder, sql] of Object.entries(release.prisma)) {
      await mkdir(join(dir, "prisma", folder), { recursive: true });
      await writeFile(join(dir, "prisma", folder, "migration.sql"), `${sql}\n`);
    }
    for (const [version, sql] of Object.entries(release.goose)) {
      const body = `-- +goose Up\n-- +goose StatementBegin\n${sql}\n-- +goose StatementEnd\n`;
      await writeFile(join(dir, "goose", `${version}_e2e.sql`), body);
    }
  }
  return {
    name,
    dir,
    postgresUrl: url.toString(),
    password: decodeURIComponent(url.password),
    postgres: new Pool({ connectionString: url.toString(), max: 4 }),
    admin,
    clickhouse: createClient({ url: CH_URL, database: name }),
    root,
  };
}

async function closeScratch({
  name,
  admin,
  postgres,
  clickhouse,
  root,
  dir,
}: Scratch): Promise<void> {
  await postgres.end();
  for (let attempt = 0; attempt < 50; attempt++) {
    const open = await admin.query<{ count: string }>(
      "SELECT count(*) AS count FROM pg_stat_activity WHERE datname = $1",
      [name],
    );
    if (open.rows[0]?.count === "0") break;
    await sleep(100);
  }
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
  await clickhouse.close();
  await root.command({ query: `DROP DATABASE IF EXISTS ${name}` });
  await root.close();
  await rm(dir, { recursive: true, force: true });
}

/**
 * A test body on Postgres and ClickHouse databases and a folder of its own, dropped when it
 * ends, so tests run at once; `prepare` runs first on the same databases.
 */
function inScratch(body: () => Promise<void>, prepare?: () => Promise<void>) {
  return async ({ onTestFinished }: TestContext) => {
    const opened = await openScratch();
    onTestFinished(() => closeScratch(opened));
    await scratches.run(opened, async () => {
      await prepare?.();
      await body();
    });
  };
}

/** The tables one Postgres schema of the scratch database holds, by name. */
async function tablesIn(schema: string): Promise<string[]> {
  const { rows } = await scratch().postgres.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1`,
    [schema],
  );
  return rows.map((row) => row.name);
}

function reader(client: ClickHouseClient): UpgradeClickHouse {
  return {
    async queryRows<Row extends object>(sql: string): Promise<Row[]> {
      try {
        return await (await client.query({ query: sql, format: "JSONEachRow" })).json<Row>();
      } catch (error) {
        if (error instanceof ClickHouseError && error.type === "UNKNOWN_TABLE") return [];
        throw error;
      }
    },
  };
}

/** A private route of the e2e: its own database on the test ClickHouse. */
type PrivateRoute = { organizationId: string; database: string };
/** One ClickHouse target the real applier steps: its ledger name and its database. */
type ClickHouseTarget = { name: string; database: string };

/** The test ClickHouse's URL naming one database, as CLICKHOUSE_URL and its routes do. */
function databaseUrl({ database }: { database: string }): string {
  const url = new URL(CH_URL ?? "");
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * The real applier: `prisma migrate deploy` and goose `up-to` over the fixture's folders, on the
 * scratch database as shared and on each private route; the image's own reader reads goose.
 */
function realApplier({
  image,
  privateRoutes = [],
}: {
  image: string;
  privateRoutes?: PrivateRoute[];
}): UpgradeSchemaApplier {
  const upTo = (release: string | null) =>
    FIXTURE.filter((each) => each.release <= (release ?? image));
  const clickhouse: ClickHouseTarget[] = [{ name: "shared", database: scratch().name }];
  const environment: Record<string, string> = {
    CLICKHOUSE_URL: databaseUrl({ database: scratch().name }),
  };
  for (const { organizationId, database } of privateRoutes) {
    clickhouse.push({ name: `private:${organizationId}`, database });
    environment[`CLICKHOUSE_URL__e2e__${organizationId}`] = databaseUrl({ database });
  }
  const stepTarget = ({ name, database }: ClickHouseTarget) => {
    const dsn = new URL(CH_URL ?? "");
    dsn.pathname = "/";
    dsn.searchParams.set("database", database);
    const table = `${database}.goose_db_version`;
    return { name, dsn: dsn.toString(), table, migrationsDir: join(scratch().dir, "goose") };
  };
  const apply = (releases: Release[], targets: ClickHouseTarget[], signal: AbortSignal) =>
    applyRelease({
      release: releases.at(-1)?.release ?? "none",
      prismaFolders: releases.flatMap((each) =>
        Object.keys(each.prisma).map((folder) => join(scratch().dir, "prisma", folder)),
      ),
      gooseUpTo: Number(Object.keys(releases.at(-1)?.goose ?? {}).at(-1)),
      postgresUrl: scratch().postgresUrl,
      clickhouseTargets: targets.map(stepTarget),
      environment: ENVIRONMENT,
      tools: { goose: GOOSE },
      signal,
    });
  const postgresOf = (report: ReleaseApplyReport): SchemaTargetReport => {
    const first = report.targets[0];
    const ok = first?.status === "applied";
    let error: string | null = ok ? null : "no report";
    if (first?.status === "failed") error = first.message;
    if (first?.status === "skipped") error = first.reason;
    return { engine: "postgres", target: "postgres", ok, error };
  };
  const clickhouseOf = async ({
    outcome,
    target,
  }: {
    outcome: StepTargetReport | undefined;
    target: ClickHouseTarget;
  }): Promise<SchemaTargetReport> => {
    const failed = outcome?.status === "failed" ? outcome.message : null;
    const client = createClient({ url: CH_URL, database: target.database });
    const applied = await gooseAppliedStepIds({ clickhouse: reader(client) }).finally(() =>
      client.close(),
    );
    const ok = failed === null;
    return { engine: "clickhouse", target: target.name, ok, error: failed, applied };
  };
  // Bare goose cannot create a database; the image's bootstrapDatabase does
  // (clickhouse-migrations goose.migration-runner.ts), so this stands in for it.
  const bootstrap = async ({ targets }: { targets: ClickHouseTarget[] }) => {
    for (const { database } of targets) {
      await scratch().root.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
    }
  };
  const outcomeOn = ({ report, target }: { report: ReleaseApplyReport; target: string }) =>
    report.targets.find((each) => each.target === target);
  const lastGoose = Math.max(...upTo(null).flatMap((each) => Object.keys(each.goose).map(Number)));
  return {
    async apply({ release, signal, skipTargets }) {
      const targets = clickhouse.filter(({ name }) => !skipTargets?.has(name));
      await bootstrap({ targets });
      const report = await apply(upTo(release), targets, signal);
      const reports: SchemaTargetReport[] = [postgresOf(report)];
      for (const target of targets) {
        const outcome = outcomeOn({ report, target: target.name });
        reports.push(await clickhouseOf({ outcome, target }));
      }
      return reports;
    },
    // As the image's catch-up does: goose alone on the targets named, no Prisma, no cache.
    async catchUpClickHouse({ targets: named, signal }) {
      const targets = clickhouse.filter(({ name }) => named.has(name));
      await bootstrap({ targets });
      const reports: SchemaTargetReport[] = [];
      for (const target of targets) {
        const outcome = await gooseUpToVersion({
          target: stepTarget(target),
          version: lastGoose,
          environment: ENVIRONMENT,
          tools: { goose: GOOSE },
          signal,
        });
        reports.push(await clickhouseOf({ outcome, target }));
      }
      return reports;
    },
    readClickHouseTargets: ({ skipTargets, signal }) =>
      readClickHouseTargets({ inputs: { environment }, skipTargets, signal }),
  };
}

function runnerFor({
  release,
  host = "pod-a",
  lines = [],
  hostile = false,
  ...overrides
}: {
  release: string;
  host?: string;
  lines?: Line[];
  hostile?: boolean;
} & Partial<UpgradeRunnerOptions>) {
  const all = manifests({ hostile });
  const shipped = all.filter((each) => each.release <= release).flatMap((each) => each.steps);
  return createUpgradeRunner({
    postgres: scratch().postgres,
    clickhouse: reader(scratch().clickhouse),
    image: { release, steps: shipped },
    releases: { manifests: all },
    applier: realApplier({ image: release }),
    identity: { image: release, host },
    log: {
      info: (message, fields = {}) => void lines.push({ level: "info", message, fields }),
      warn: (message, fields = {}) => void lines.push({ level: "warn", message, fields }),
    },
    lease: { ttlMs: 60_000, heartbeatMs: 10_000, waitMs: 90_000, pollMs: 100 },
    retry: { attempts: 1, backoffMs: 1 },
    ...overrides,
  });
}

const run = (
  runner: ReturnType<typeof createUpgradeRunner>,
  signal = new AbortController().signal,
) => runner.run({ signal });
const ledger = () => UpgradeLedgerRepository.create({ postgres: scratch().postgres });
const statusOf = async (id: string) =>
  (await ledger().findSteps()).find((s) => s.id === id)?.status;
const copyNotes = (run: MigrationStep["run"], description = "copies the notes"): MigrationStep =>
  defineMigrationStep({
    id: "dataset:copy-notes",
    kind: "data",
    mode: "blocking",
    description,
    run,
  });
const ALL_SCHEMA = [
  "prisma:20260101000000_create_alpha",
  "prisma:20260102000000_add_alpha_note",
  "clickhouse:00001",
  "clickhouse:00002",
];

async function columns(table: string): Promise<string[]> {
  const result = await scratch().postgres.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name",
    [table],
  );
  return result.rows.map((row) => row.column_name);
}

async function clickhouseColumns(client = scratch().clickhouse): Promise<string[]> {
  const rows = await reader(client).queryRows<{ name: string }>(
    "SELECT name FROM system.columns WHERE database = currentDatabase() AND table = 'alpha_events' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

describe.skipIf(!DB_URL || !CH_URL)(
  "the upgrade, end to end over live stores",
  { concurrent: true },
  () => {
    describe("when the databases are empty", () => {
      /** @scenario "A fresh install from an empty database applies every migration, then a re-run is a no-op" */
      it(
        "applies every migration, records it done, and a second run changes nothing",
        inScratch(async () => {
          const outcome = await run(
            runnerFor({ release: "3.21.0", codeSteps: [copyNotes(async () => ({}))] }),
          );
          expect(outcome).toMatchObject({ code: "done", exitCode: 0 });
          expect(await columns("Alpha")).toEqual(["id", "note"]);
          expect(await clickhouseColumns()).toEqual(["id", "note"]);
          for (const id of ALL_SCHEMA) expect(await statusOf(id), id).toBe("done");
          expect(await statusOf("dataset:copy-notes")).toBe("not-needed");

          const before = await ledger().findSteps();
          const again = runnerFor({ release: "3.21.0" });
          const second = await run(again);
          expect(second).toMatchObject({ code: "done", detail: { applied: [] } });
          expect(await ledger().findSteps()).toEqual(before);
          expect(await tablesIn("public")).toEqual(["Alpha", "_prisma_migrations"]);
          expect(await tablesIn("public_upgrade_ledger")).toEqual([
            "_langwatch_serving_roster",
            "_langwatch_upgrade_lease",
            "_langwatch_upgrade_run",
            "_langwatch_upgrade_step",
            "_langwatch_upgrade_target",
            "_langwatch_upgrade_tenant_state",
          ]);
        }),
      );

      /** @scenario "A first run announces itself, the number of migrations, and that serving follows" */
      it(
        "narrates the first run from its first line to its last",
        inScratch(async () => {
          const lines: Line[] = [];
          await run(
            runnerFor({ release: "3.21.0", lines, codeSteps: [copyNotes(async () => ({}))] }),
          );
          expect(lines[0]?.message).toMatch(
            /^first run: .*creates its ledger in its own Postgres schema/,
          );
          expect(lines.map((line) => line.message)).toContainEqual(
            expect.stringMatching(
              /^first run: applying 4 schema migrations \(2 Postgres, 2 ClickHouse\).*then the api and worker serve/,
            ),
          );
          expect(lines.at(-1)?.message).toMatch(/^first run finished in \d+ ms/);
          expect(lines.at(-1)?.fields).toMatchObject({
            next: expect.stringContaining("pnpm task upgrade status"),
          });
        }),
      );

      /** @scenario "No log line of a full upgrade carries the database password" */
      it(
        "never logs the password the database URL carries",
        inScratch(async () => {
          const lines: Line[] = [];
          expect(decodeURIComponent(scratch().postgresUrl)).toContain(scratch().password);
          await run(
            runnerFor({ release: "3.21.0", lines, codeSteps: [copyNotes(async () => ({}))] }),
          );
          expect(lines.length).toBeGreaterThan(5);
          expect(JSON.stringify(lines)).not.toContain(scratch().password);
        }),
      );
    });

    describe("when the installation is on 3.20.1", () => {
      const prepare = async () => {
        const installed = await run(runnerFor({ release: "3.20.1" }));
        if (installed.code !== "done")
          throw new Error(`installing 3.20.1 failed: ${installed.message}`);
      };

      /** @scenario "An installation on an older release upgrades to the next release" */
      it(
        "applies the next release on both stores and runs its blocking step once",
        inScratch(async () => {
          expect(await columns("Alpha")).toEqual(["id"]);
          let runs = 0;
          const steps = [copyNotes(async () => ({ copied: ++runs }))];
          const outcome = await run(runnerFor({ release: "3.21.0", codeSteps: steps }));
          expect(outcome.code).toBe("done");
          expect(await columns("Alpha")).toEqual(["id", "note"]);
          expect(await clickhouseColumns()).toEqual(["id", "note"]);
          expect(runs).toBe(1);
          expect(
            (await ledger().findSteps()).find((s) => s.id === "dataset:copy-notes"),
          ).toMatchObject({
            status: "done",
            report: { copied: 1 },
          });
        }, prepare),
      );

      /** @scenario "A private route the release apply leaves behind is caught up by goose alone" */
      it(
        "applies the release once, then runs goose alone on the route",
        inScratch(async () => {
          const database = `${scratch().name}_org_3`;
          const route = createClient({ url: CH_URL, database });
          const real = realApplier({
            image: "3.21.0",
            privateRoutes: [{ organizationId: "org_3", database }],
          });
          const calls: (string | null)[] = [];
          const catchUps: string[][] = [];
          // The route is unreachable while the release applies and answers by the catch-up.
          const applier: UpgradeSchemaApplier = {
            ...real,
            apply: (args) => {
              calls.push(args.release);
              const skipTargets = new Set([...(args.skipTargets ?? []), "private:org_3"]);
              return real.apply({ ...args, skipTargets });
            },
            catchUpClickHouse: async (args) => {
              catchUps.push([...args.targets]);
              return (await real.catchUpClickHouse?.(args)) ?? [];
            },
          };
          try {
            const steps = [copyNotes(async () => ({}))];
            const outcome = await run(runnerFor({ release: "3.21.0", applier, codeSteps: steps }));
            expect(outcome).toMatchObject({ code: "done", exitCode: 0 });
            expect(calls).toEqual(["3.21.0"]);
            expect(catchUps).toEqual([["private:org_3"]]);
            const applied = await gooseAppliedStepIds({ clickhouse: reader(route) });
            expect([...applied].toSorted()).toEqual(["clickhouse:00001", "clickhouse:00002"]);
            expect(await clickhouseColumns(route)).toEqual(["id", "note"]);
          } finally {
            await route.close();
            await scratch().root.command({ query: `DROP DATABASE IF EXISTS ${database}` });
          }
        }, prepare),
      );

      /** @scenario "Each phase is logged as it starts and ends, with its elapsed time and the next action" */
      it(
        "logs a start and an end line for every phase, each with the next action",
        inScratch(async () => {
          const lines: Line[] = [];
          await run(
            runnerFor({ release: "3.21.0", lines, codeSteps: [copyNotes(async () => ({}))] }),
          );
          for (const phase of ["preflight", "postgres-schema", "clickhouse-schema", "reconcile"]) {
            const own = lines.filter((line) => line.fields.phase === phase);
            expect(
              own.map((line) => line.message),
              phase,
            ).toEqual([
              expect.stringMatching(/started: waiting on /),
              expect.stringMatching(/succeeded in \d+ ms$/),
            ]);
            expect(own[0]?.fields).toMatchObject({
              waitingOn: expect.any(String),
              elapsedMs: expect.any(Number),
            });
            expect(own[1]?.fields).toMatchObject({ phaseElapsedMs: expect.any(Number) });
            for (const line of own) expect(line.fields.next, phase).toEqual(expect.any(String));
          }
        }, prepare),
      );

      /** @scenario "A blocking code step is announced and timed" */
      it(
        "announces the step by id and description, then reports it done with its time",
        inScratch(async () => {
          const lines: Line[] = [];
          await run(
            runnerFor({ release: "3.21.0", lines, codeSteps: [copyNotes(async () => ({}))] }),
          );
          const messages = lines.filter((line) => line.fields.step === "dataset:copy-notes");
          expect(messages.map((line) => line.message)).toEqual([
            "blocking step dataset:copy-notes started (from the start): copies the notes",
            expect.stringMatching(/^blocking step dataset:copy-notes done in \d+ ms$/),
          ]);
        }, prepare),
      );

      /** @scenario "A blocking step interrupted mid-run resumes from its checkpoint" */
      it(
        "hands the second run the checkpoint the interrupted one saved",
        inScratch(async () => {
          const interrupt = new AbortController();
          const seen: unknown[] = [];
          const step = copyNotes(async ({ checkpoint, signal }) => {
            seen.push(checkpoint.resumeFrom);
            if (checkpoint.resumeFrom === null) {
              await checkpoint.save({ report: { copied: 2 } });
              interrupt.abort(new Error("the pod was stopped"));
              signal.throwIfAborted();
            }
            return { copied: 5 };
          });
          const first = await run(
            runnerFor({ release: "3.21.0", codeSteps: [step] }),
            interrupt.signal,
          );
          expect(first.exitCode).toBe(1);
          const second = await run(runnerFor({ release: "3.21.0", codeSteps: [step] }));
          expect(second.code).toBe("done");
          expect(seen).toEqual([null, { copied: 2 }]);
          expect(await statusOf("dataset:copy-notes")).toBe("done");
        }, prepare),
      );

      /** @scenario "Two upgraders at once - one takes the lease, the other waits and reports the holder" */
      /** @scenario "A second upgrader waiting for the lease says who holds it, how long it has waited and what to do" */
      it(
        "lets one upgrader apply while the other waits, names the holder, then finds nothing",
        inScratch(async () => {
          const linesA: Line[] = [];
          const linesB: Line[] = [];
          const slow = copyNotes(async () => {
            await sleep(1_500);
            return {};
          });
          const outcomes = await Promise.all([
            run(runnerFor({ release: "3.21.0", host: "pod-a", lines: linesA, codeSteps: [slow] })),
            sleep(300).then(() =>
              run(
                runnerFor({ release: "3.21.0", host: "pod-b", lines: linesB, codeSteps: [slow] }),
              ),
            ),
          ]);
          expect(outcomes.map((outcome) => outcome.code)).toEqual(["done", "done"]);
          expect(
            outcomes
              .map((outcome) => (outcome.detail.applied as string[]).length)
              .toSorted((a, b) => a - b),
          ).toEqual([0, 3]);
          const waiting = linesB.find((line) => line.fields.phase === "lease");
          expect(waiting?.message).toMatch(
            /^waiting for the upgrade lease held by pod-a:\S+ on pod-a \(3\.21\.0\)/,
          );
          expect(waiting?.fields).toMatchObject({
            waitedMs: expect.any(Number),
            waitMs: 90_000,
            next: expect.any(String),
          });
        }, prepare),
      );

      /** @scenario "A step that throws leaves the ledger consistent and the next run names the failing step" */
      it(
        "records the failure consistently and names the step on the next run",
        inScratch(async () => {
          const broken = copyNotes(async () => {
            throw new Error('relation "Ghost" does not exist');
          });
          const first = await run(runnerFor({ release: "3.21.0", codeSteps: [broken] }));
          expect(first).toMatchObject({
            code: "step_failed",
            detail: { step: "dataset:copy-notes" },
          });
          const steps = await ledger().findSteps();
          expect(steps.filter((each) => each.status === "running")).toEqual([]);
          expect(steps.find((each) => each.id === "dataset:copy-notes")).toMatchObject({
            status: "failed",
            lastError: expect.stringContaining("Ghost"),
          });
          expect((await ledger().findRuns()).at(-1)).toMatchObject({ outcome: "failed" });
          const runner = UpgradeRunnerRepository.create({ postgres: scratch().postgres });
          expect(await runner.findLease({ name: "upgrade" })).toBeNull();

          const second = await run(runnerFor({ release: "3.21.0", codeSteps: [broken] }));
          expect(second).toMatchObject({
            code: "step_failed",
            detail: { step: "dataset:copy-notes" },
          });
          expect(second.message).toContain("dataset:copy-notes");
        }, prepare),
      );

      /** @scenario "Hostile text in a step id or description is stored verbatim and never executed" */
      it(
        "stores the text as data and leaves every ledger table in place",
        inScratch(async () => {
          const steps = [copyNotes(async () => ({}), HOSTILE)];
          const outcome = await run(
            runnerFor({ release: "3.21.0", hostile: true, codeSteps: steps }),
          );
          expect(outcome.code).toBe("done");
          const recorded = await ledger().findSteps();
          expect(recorded.find((each) => each.id === `dataset:${HOSTILE}`)).toMatchObject({
            description: HOSTILE,
          });
          expect(recorded.find((each) => each.id === "dataset:copy-notes")).toMatchObject({
            description: HOSTILE,
          });
          const tables = await scratch().postgres.query<{ present: string | null }>(
            "SELECT to_regclass('public_upgrade_ledger._langwatch_upgrade_run')::text AS present",
          );
          expect(tables.rows[0]?.present).toBe("public_upgrade_ledger._langwatch_upgrade_run");
        }, prepare),
      );

      /** @scenario "A roster outage never takes an admitted process out of service" */
      it(
        "keeps serving through a roster outage past the stale bound, and after it",
        inScratch(async () => {
          const repository = ledger();
          const roster = createServingRoster({
            ledger: repository,
            staleAfterMs: 600,
            refreshEveryMs: 100,
          });
          const gate = createUpgradeGate({
            role: "worker",
            processId: "pod-c:1:worker",
            image: { release: "3.20.1", blockingSteps: [], name: "3.20.1", declaredSteps: [] },
            ledger: {
              findSteps: () => repository.findSteps(),
              findRuns: () => repository.findRuns(),
            },
            roster,
            schemaIsEmpty: async () => false,
          });
          expect(await gate.admit()).toMatchObject({ admitted: true });
          expect(gate.serving()).toBe(true);
          await scratch().postgres.query(
            'ALTER TABLE "public_upgrade_ledger"."_langwatch_serving_roster" RENAME TO "_roster_away"',
          );
          await sleep(1_200);
          expect(gate.serving()).toBe(true);
          await scratch().postgres.query(
            'ALTER TABLE "public_upgrade_ledger"."_roster_away" RENAME TO "_langwatch_serving_roster"',
          );
          await sleep(400);
          expect(gate.serving()).toBe(true);
          await gate.release();
        }, prepare),
      );

      /** @scenario "A serving process with no ClickHouse refuses by name" */
      it(
        "refuses an api on a live installation when no ClickHouse is configured",
        inScratch(async () => {
          const declared = Object.values(storesOwner.secrets);
          const environment = { DATABASE_URL: scratch().postgresUrl };
          const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv());
          const gate = await servingUpgradeGate({
            secrets: secrets.scopeTo("upgrade-e2e", declared),
            role: "api",
          });
          const verdict = await gate.admit();
          expect(verdict).toMatchObject({ admitted: false, outcome: "no-clickhouse" });
          expect(verdict.admitted ? "" : verdict.refusal).toContain("CLICKHOUSE_URL");
        }, prepare),
      );
    });

    describe("when a ClickHouse target falls behind a current ledger", () => {
      const GOOSE_IDS = ["clickhouse:00001", "clickhouse:00002"];
      const codeSteps = () => [copyNotes(async () => ({}))];
      const messages = (lines: Line[]) => lines.map((line) => line.message);
      const statusesOn = (target: string) =>
        Promise.all(
          GOOSE_IDS.map(
            async (stepId) =>
              (await ledger().findTargets({ stepId })).find((row) => row.target === target)?.status,
          ),
        );

      const prepare = async () => {
        const installed = await run(runnerFor({ release: "3.21.0", codeSteps: codeSteps() }));
        if (installed.code !== "done")
          throw new Error(`installing 3.21.0 failed: ${installed.message}`);
      };

      /** @scenario "A new private ClickHouse route on a live server is caught up" */
      it(
        "applies goose on the route's database, records its rows done and says why",
        inScratch(async () => {
          const database = `${scratch().name}_org_2`;
          await scratch().root.command({ query: `CREATE DATABASE ${database}` });
          const route = createClient({ url: CH_URL, database });
          try {
            const lines: Line[] = [];
            const privateRoutes = [{ organizationId: "org_2", database }];
            const applier = realApplier({ image: "3.21.0", privateRoutes });
            const outcome = await run(
              runnerFor({ release: "3.21.0", lines, applier, codeSteps: codeSteps() }),
            );
            expect(outcome).toMatchObject({ code: "done", exitCode: 0 });
            const tables = await reader(route).queryRows<{ name: string }>(
              "SELECT name FROM system.tables WHERE database = currentDatabase() ORDER BY name",
            );
            expect(tables.map((table) => table.name)).toEqual(["alpha_events", "goose_db_version"]);
            const applied = await gooseAppliedStepIds({ clickhouse: reader(route) });
            expect([...applied].toSorted()).toEqual(GOOSE_IDS);
            expect(await clickhouseColumns(route)).toEqual(["id", "note"]);
            expect(await statusesOn("private:org_2")).toEqual(["done", "done"]);
            expect(messages(lines)).toContain(
              "caught up ClickHouse target private:org_2: it holds no goose history",
            );
          } finally {
            await route.close();
            await scratch().root.command({ query: `DROP DATABASE IF EXISTS ${database}` });
          }
        }, prepare),
      );

      /** @scenario "A dropped shared ClickHouse database is recreated and caught up" */
      it(
        "recreates the shared database, applies goose on it and logs why",
        inScratch(async () => {
          await scratch().root.command({ query: `DROP DATABASE ${scratch().name}` });
          const lines: Line[] = [];
          // As the image does: a database that does not exist reads as no goose history.
          const clickhouse = sqlReader({ client: scratch().clickhouse });
          const outcome = await run(
            runnerFor({ release: "3.21.0", lines, clickhouse, codeSteps: codeSteps() }),
          );
          expect(outcome).toMatchObject({ code: "done", exitCode: 0 });
          expect(await clickhouseColumns()).toEqual(["id", "note"]);
          expect(await statusesOn("shared")).toEqual(["done", "done"]);
          expect(messages(lines)).toContain(
            "caught up ClickHouse target shared: it holds no goose history",
          );
        }, prepare),
      );
    });
  },
);
