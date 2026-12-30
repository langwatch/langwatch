/**
 * The worker booted and run as `main.ts` runs it, wholly live over the local Postgres, Redis and
 * a migrated ClickHouse (ARCHITECTURE.md §7: one store tier per process). Every secret is a
 * synthetic test value: nothing here is read from `.env`.
 */
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { classifyEventLogRowRetention } from "@langwatch/data-retention-contract/event-log-retention-policy";
import { generate } from "@langwatch/ksuid";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { processConfig, Server } from "@langwatch/process";
import { assertOldWritersGone } from "@langwatch/upgrade/serving-roster";
import { Redis } from "ioredis";

import { processModules } from "../process-modules.generated.ts";
import { upgradedLiveDatabase } from "./live-upgrade.fixture.ts";
import { WORKER_TEMPLATE_DATABASE } from "./worker-template-database.global-setup.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const clickHouseUrl = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;

/** Whether the local Postgres, Redis and ClickHouse a live boot needs are named. */
export const liveStoresConfigured = Boolean(databaseUrl && redisUrl && clickHouseUrl);

const SYNTHETIC_ENVIRONMENT: Readonly<Record<string, string>> = {
  NODE_ENV: "test",
  // No quick tunnel from a test process: it would open a real one where cloudflared is on PATH.
  VOICE_TUNNEL: "false",
  VOICE_WS_PORT: "0",
  WORKER_METRICS_PORT: "0",
  BASE_HOST: "http://langwatch.test",
  API_KEY_PEPPER: "synthetic-api-key-pepper",
  CREDENTIALS_SECRET: "0".repeat(64),
};

let migrated: Promise<string> | undefined;

/** One migrated endpoint per test process; `CLICKHOUSE_CLUSTER` would demand a Keeper. */
function migratedClickHouse(): Promise<string> {
  migrated ??= (async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "worker-live",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    const { url } = endpoint;
    await migrateTestClickHouseOnce({
      url,
      migrate: async () => {
        const previousCluster = process.env.CLICKHOUSE_CLUSTER;
        delete process.env.CLICKHOUSE_CLUSTER;
        try {
          await ClickHouseMigrateTask.createFromConfig({
            config: { buildTime: false, sharedUrl: url, privateEndpoints: [] },
          }).execute();
        } finally {
          if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
        }
      },
    });
    return endpoint.url;
  })();
  return migrated;
}

/** Boots the worker and starts its consumers, over a Postgres already upgraded. */
async function bootUpgradedWorker({
  environment,
}: {
  environment: Readonly<Record<string, string>>;
}) {
  if (!redisUrl) throw new Error("the live worker needs the test Redis");
  const clickHouseUrl = await migratedClickHouse();
  const server = await Server.create("langwatch-worker")
    .withEnvironment({
      ...SYNTHETIC_ENVIRONMENT,
      REDIS_URL: redisUrl,
      CLICKHOUSE_URL: clickHouseUrl,
      ...environment,
    })
    .withConfig(processConfig(processModules, "worker"))
    .withProcessOwnership(false)
    .withSecrets((_config, secrets) => secrets.withEnv())
    .start();
  const application = await server
    .container("worker")
    .boot({ classifyEventLogRetention: classifyEventLogRowRetention });
  await server.run(application);

  return { application, close: () => server.close() };
}

/**
 * Creates `name` as a copy of this run's upgraded database, which the first suite to ask makes:
 * a copy takes a second, an upgrade of an empty Postgres most of a minute.
 */
async function createUpgradedDatabase({ admin, name }: { admin: PrismaClient; name: string }) {
  const template = process.env[WORKER_TEMPLATE_DATABASE];
  if (!databaseUrl || !redisUrl || !template)
    throw new Error("the live worker needs the test stores and the run's template database");
  const existing = await admin.$queryRaw<
    unknown[]
  >`SELECT 1 FROM pg_database WHERE datname = ${template}`;
  if (existing.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE "${template}"`);
  const url = new URL(databaseUrl);
  url.pathname = `/${template}`;
  await upgradedLiveDatabase({
    databaseUrl: url.toString(),
    redisUrl,
    clickHouseUrl: await migratedClickHouse(),
  });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
}

/**
 * Postgres and Redis no other suite writes to. A worker runs every process wake its Postgres
 * holds, so on the shared one a suite waits behind the wakes other suites left there.
 */
async function ownStores({ redisDbIndex }: { redisDbIndex: string }) {
  if (!databaseUrl || !redisUrl)
    throw new Error("the live worker needs the test Postgres and Redis");
  // A run that was killed leaves its jobs on the queue.
  const redis = new Redis(redisUrl, { db: Number(redisDbIndex) });
  await redis.flushdb();
  await redis.quit();

  const admin = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(databaseUrl).adapter,
  });
  const name = `worker_live_${generate("test").toString().toLowerCase()}`;
  await createUpgradedDatabase({ admin, name });
  const own = new URL(databaseUrl);
  own.pathname = `/${name}`;

  return {
    databaseUrl: own.toString(),
    drop: async () => {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.$disconnect();
    },
  };
}

/**
 * No older release ever served this database, so its steps need not wait for one to stop: the
 * recorded fact an operator gives with `pnpm task upgrade old-writers-gone`.
 */
async function recordNoOlderRelease({ databaseUrl: ownUrl }: { databaseUrl: string }) {
  const prisma = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(ownUrl).adapter,
  });
  try {
    await assertOldWritersGone({
      postgres: {
        query: async (text, values = []) => ({
          rows: await prisma.$queryRawUnsafe(text, ...values),
        }),
      },
      actor: "live worker fixture",
    });
  } finally {
    await prisma.$disconnect();
  }
}

/** The live worker over an upgraded Postgres database of its own, dropped on close. */
export async function bootIsolatedLiveWorker({
  redisDbIndex,
  environment = {},
}: {
  redisDbIndex: string;
  environment?: Readonly<Record<string, string>>;
}): Promise<IsolatedLiveWorker> {
  const stores = await ownStores({ redisDbIndex });
  try {
    const worker = await bootUpgradedWorker({
      environment: {
        ...environment,
        REDIS_DB_INDEX: redisDbIndex,
        DATABASE_URL: stores.databaseUrl,
      },
    });
    await recordNoOlderRelease({ databaseUrl: stores.databaseUrl }).catch(async (error) => {
      await worker.close();
      throw error;
    });
    return {
      ...worker,
      databaseUrl: stores.databaseUrl,
      close: () => worker.close().finally(stores.drop),
    };
  } catch (error) {
    await stores.drop();
    throw error;
  }
}

export type LiveWorker = Awaited<ReturnType<typeof bootUpgradedWorker>>;
/** A worker on a database of its own, which a suite may also read and write by hand. */
export type IsolatedLiveWorker = LiveWorker & Readonly<{ databaseUrl: string }>;

/** Room for {@link bootIsolatedLiveWorker} to migrate an empty Postgres and ClickHouse. */
export const ISOLATED_BOOT_TIMEOUT_MS = 600_000;
