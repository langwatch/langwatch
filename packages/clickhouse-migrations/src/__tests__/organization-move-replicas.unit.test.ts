/** @vitest-environment node */

/**
 * Closing a server of three replicas. A local HTTP server answers as ClickHouse does when one of
 * them is away or behind.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OrganizationMoveServer } from "../organization-move.server.ts";

const NAME = "langwatch_move_acme_1";
const GONE = { status: 500, code: "81", body: `Database ${NAME} does not exist` };

interface Answer {
  readonly status?: number;
  readonly code?: string;
  readonly body: string;
}

const lines = (rows: readonly object[]): Answer => ({
  body: rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
});

const replicas = (...found: number[]) =>
  lines(found.map((count, index) => ({ replica: `replica-${index + 1}:uuid`, found: count })));

describe("given a shared server of three replicas", () => {
  let http: Server;
  let client: ClickHouseClient;
  let server: OrganizationMoveServer;
  /** What the server answers to a statement that holds the text, the first match first. */
  let answers: [string, Answer][];

  beforeEach(async () => {
    answers = [
      ["AS knowsAlias", lines([{ replicas: 3, copies: 3, knowsAlias: 0 }])],
      ["DROP DATABASE", { body: "" }],
      ["SELECT name FROM system.tables", lines([{ name: "event_log" }])],
      ["INSERT INTO", GONE],
    ];
    http = createServer(async (request, response) => {
      const statement = await text(request);
      const answer = answers.find(([part]) => statement.includes(part))?.[1] ?? { body: "" };
      response.statusCode = answer.status ?? 200;
      if (answer.code !== undefined) {
        response.setHeader("X-ClickHouse-Exception-Code", answer.code);
      }
      response.end(
        answer.code === undefined
          ? answer.body
          : `Code: ${answer.code}. DB::Exception: ${answer.body}. (REFUSED)`,
      );
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound");
    client = createClient({ url: `http://127.0.0.1:${address.port}/langwatch` });
    server = await OrganizationMoveServer.open({ client, database: "langwatch", cluster: "main" });
  });

  afterEach(async () => {
    await client.close();
    await new Promise((resolve) => http.close(resolve));
  });

  const close = () => server.closeWrites({ name: NAME, timeoutMs: 300 });

  it("is closed once every replica dropped the database and a write to it was refused", async () => {
    answers.push(["system.databases", replicas(0, 0, 0)]);

    await expect(close()).resolves.toBeUndefined();
  });

  /** @scenario "The server counts as closed only when every replica refuses" */
  it.each<{ when: string; statement: string; answer: Answer; names: string }>([
    {
      when: "one still has the database",
      statement: "system.databases",
      answer: replicas(0, 0, 1),
      names: "replica-3 (1), of 3 replicas",
    },
    {
      when: "one sends no answer",
      statement: "system.databases",
      answer: replicas(0, 0),
      names: "replica-1 (0), replica-2 (0), of 3 replicas",
    },
    {
      when: "one cannot be reached",
      statement: "system.databases",
      answer: { status: 500, code: "279", body: "All connection tries failed for replica-3" },
      names: "replica-3",
    },
    {
      when: "the drop did not end on one in time",
      statement: "DROP DATABASE",
      answer: { status: 500, code: "159", body: "Not finished on replica-3" },
      names: "replica-3",
    },
    {
      when: "a write to the database is still taken",
      statement: "INSERT INTO",
      answer: { body: "" },
      names: "was not refused",
    },
  ])("is not closed when $when", async ({ statement, answer, names }) => {
    answers = [[statement, answer], ...answers, ["system.databases", replicas(0, 0, 0)]];

    await expect(close()).rejects.toMatchObject({
      code: "move_server_not_closed",
      message: expect.stringContaining(names),
    });
  });
});
