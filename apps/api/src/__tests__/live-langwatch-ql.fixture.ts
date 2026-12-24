/** LangWatchQL provisioned over the live test stores, for a suite that runs real queries. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { TASKS_APP_DIRECTORY } from "@langwatch/upgrade/gate";

import { liveDatabaseUrl, SYNTHETIC_ENVIRONMENT } from "./api-live.fixture.ts";
import { upgradedLiveDatabase } from "./live-upgrade.fixture.ts";
import { startMigratedClickHouseEndpoint } from "./monitor-performance.fixture.ts";

/** A suite's own restricted identity, so it never meets another suite's or a dev stack's. */
export function langWatchQLEnvironment({ suite }: { suite: string }): Record<string, string> {
  return {
    LWQL_CLICKHOUSE_USER: `langwatch_test_${suite}_lwql`,
    LWQL_CLICKHOUSE_PASSWORD: "synthetic-lwql-password",
    LWQL_POSTGRES_READER_ROLE: `langwatch_test_${suite}_lwql_reader`,
    LWQL_POSTGRES_READER_PASSWORD: "synthetic-lwql-reader-password",
    LWQL_ACCESS_MODEL_MODE: "sql",
  };
}

/**
 * Provisions that identity as the upgrade's reconciler does, and after the upgrade: a table has
 * one row policy, and it names the identity provisioned last.
 */
export async function provisionLangWatchQL({
  environment,
}: {
  environment: Readonly<Record<string, string>>;
}): Promise<void> {
  const { url } = await startMigratedClickHouseEndpoint();
  const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL ?? "";
  await upgradedLiveDatabase({ databaseUrl: liveDatabaseUrl(), redisUrl, clickHouseUrl: url });
  const outcome = await new Promise<{ code: number; output: string }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-transform-types", "src/main.ts", "lwql-provision"],
      {
        cwd: TASKS_APP_DIRECTORY,
        stdio: "pipe",
        env: {
          ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
          ...SYNTHETIC_ENVIRONMENT,
          ...environment,
          BASE_HOST: "http://langwatch.test",
          NEXTAUTH_URL: "http://langwatch.test",
          DATABASE_URL: liveDatabaseUrl(),
          REDIS_URL: redisUrl,
          CLICKHOUSE_URL: url,
        },
      },
    );
    const chunks: string[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, output: chunks.join("") }));
  });
  if (outcome.code !== 0) {
    throw new Error(`lwql-provision exited ${outcome.code}: ${outcome.output.slice(-4000)}`);
  }
}

/**
 * Lets LangWatchQL read projects seeded straight into Postgres: creating one through the
 * application writes its key-map row, and the upgrade fills only those there when it ran.
 */
export async function mapLangWatchQLKeys({
  projects,
}: {
  projects: readonly Readonly<{ id: string; lwqlKey: string }>[];
}): Promise<void> {
  const { client } = await startMigratedClickHouseEndpoint();
  await client.insert({
    table: "lwql_api_key_tenant_map",
    values: projects.map(({ id, lwqlKey }) => ({
      KeyHash: createHash("sha256").update(lwqlKey).digest("hex"),
      TenantId: id,
    })),
    format: "JSONEachRow",
  });
}
