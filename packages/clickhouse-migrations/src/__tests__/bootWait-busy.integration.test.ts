/** @vitest-environment node */

/**
 * The connection check on a real server with the slot taken: a user capped at one statement,
 * held by a sleep, so the check answers 202 until it ends. Spec: specs/clickhouse/boot-wait.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { waitForClickHouse } from "../goose.migration-runner.ts";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const USER = `lw_boot_busy_${RUN}`;
const PASSWORD = `pw_${RUN}`;

let baseUrl: string;

function userUrl(): string {
  const url = new URL(baseUrl);
  url.username = USER;
  url.password = PASSWORD;
  url.pathname = "/default";
  return url.toString();
}

describe("the migrations' connection check on a busy ClickHouse", () => {
  let root: ClickHouseClient;
  let holder: ClickHouseClient;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "boot-wait-busy",
      names: ["shared"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("no ClickHouse endpoint started");
    baseUrl = endpoint.url;
    root = createClient({ url: baseUrl });
    await root.command({
      query: `CREATE USER ${USER} IDENTIFIED WITH plaintext_password BY '${PASSWORD}'
        SETTINGS max_concurrent_queries_for_user = 1`,
    });
    holder = createClient({ url: userUrl() });
  }, 180_000);

  afterAll(async () => {
    await holder?.close();
    await root?.command({ query: `DROP USER IF EXISTS ${USER}` });
    await root?.close();
  });

  describe("given every query slot is taken when the check starts", () => {
    /** @scenario "A real ClickHouse with every query slot taken is waited for" */
    it("waits for the slot instead of failing the migration", async () => {
      const held = holder.command({ query: "SELECT sleep(2)" });
      for (let i = 0; i < 50; i++) {
        const rows = await (
          await root.query({
            query: `SELECT count() AS n FROM system.processes WHERE user = {user:String}`,
            query_params: { user: USER },
            format: "JSONEachRow",
          })
        ).json<{ n: string }>();
        if (Number(rows[0]?.n) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const started = Date.now();

      await expect(
        waitForClickHouse({ connectionUrl: userUrl(), waitSeconds: 30 }),
      ).resolves.toBeUndefined();
      await held;

      expect(Date.now() - started).toBeGreaterThan(500);
    });
  });
});
