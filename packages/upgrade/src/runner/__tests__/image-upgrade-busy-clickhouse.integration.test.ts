/** @vitest-environment node */

/**
 * Upgrade reads on a real server with the slot taken: a user capped at one statement, held by a
 * sleep, so the read answers 202 until it ends. Spec: specs/upgrade/upgrade-command.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sqlReader } from "../image-upgrade.ts";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const USER = `lw_upgrade_busy_${RUN}`;
const PASSWORD = `pw_${RUN}`;

let baseUrl: string;

function userUrl(): string {
  const url = new URL(baseUrl);
  url.username = USER;
  url.password = PASSWORD;
  url.pathname = "/";
  return url.toString();
}

describe("the upgrade's ClickHouse reader on a server with every slot taken", () => {
  let root: ClickHouseClient;
  let holder: ClickHouseClient;
  let reader: ClickHouseClient;

  /** Takes the user's only slot for `seconds`; resolves once the server is running it. */
  async function holdTheSlot(seconds: number): Promise<{ held: Promise<unknown> }> {
    const held = holder.command({ query: `SELECT sleep(${seconds})` });
    for (let i = 0; i < 50; i++) {
      const rows = await (
        await root.query({
          query: `SELECT count() AS n FROM system.processes WHERE user = {user:String}`,
          query_params: { user: USER },
          format: "JSONEachRow",
        })
      ).json<{ n: string }>();
      if (Number(rows[0]?.n) > 0) return { held };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("the holding statement never started");
  }

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "upgrade-busy",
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
    reader = createClient({ url: userUrl() });
  }, 180_000);

  afterAll(async () => {
    await holder?.close();
    await reader?.close();
    await root?.command({ query: `DROP USER IF EXISTS ${USER}` });
    await root?.close();
  });

  describe("when the slot frees within the retry budget", () => {
    /** @scenario "The upgrade's ClickHouse reads wait out a real server with every query slot taken" */
    it("retries the refused read and answers once the slot frees", async () => {
      const refusals: unknown[] = [];
      const { held } = await holdTheSlot(1);

      const rows = await sqlReader({
        client: reader,
        retry: {
          baseDelayMs: 100,
          maxDelayMs: 400,
          onRetry: ({ error }) => refusals.push(error),
        },
      }).queryRows<{ answer: number }>("SELECT 1 AS answer");
      await held;

      expect(rows).toEqual([{ answer: 1 }]);
      expect(refusals.length).toBeGreaterThan(0);
      expect(refusals[0]).toMatchObject({ code: "202" });
    });
  });

  describe("when the server stays busy past the retry budget", () => {
    /** @scenario "The upgrade's ClickHouse reads wait out a real server with every query slot taken" */
    it("fails the read with the server's refusal", async () => {
      const { held } = await holdTheSlot(2);

      await expect(
        sqlReader({
          client: reader,
          retry: { maxAttempts: 2, baseDelayMs: 50, maxDelayMs: 50 },
        }).queryRows("SELECT 1"),
      ).rejects.toMatchObject({ code: "202" });
      await held;
    });
  });

  describe("when the server refuses the read for any other reason", () => {
    /** @scenario "The upgrade's ClickHouse reads wait out a real server with every query slot taken" */
    it("fails at once without retrying", async () => {
      const retries: unknown[] = [];

      await expect(
        sqlReader({
          client: reader,
          retry: { onRetry: ({ error }) => retries.push(error) },
        }).queryRows("SELEC 1"),
      ).rejects.toMatchObject({ code: "62" });
      expect(retries).toEqual([]);
    });
  });
});
