/**
 * The ClickHouse member retries a transient statement in place, except one over the memory limit.
 * @see specs/analytics/clickhouse-memory-safety.feature
 * @see specs/analytics/clickhouse-concurrency-resilience.feature
 */
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";

const directory = { organizationForTenant: () => Promise.resolve("organization-1") };

const MEMORY_ERRORS = [
  {
    label: "a ClickHouse exception the driver parses into its code",
    message:
      "Code: 241. DB::Exception: Query memory limit exceeded: would use 2.01 GiB (attempt to allocate chunk of 4.00 MiB), maximum: 1.86 GiB: While executing CreatingSetsTransform. (MEMORY_LIMIT_EXCEEDED)",
  },
  {
    label: "an exception relayed without its code prefix, named only in the message",
    message:
      "User memory limit exceeded: would use 9.31 GiB, maximum: 9.31 GiB. OvercommitTracker decision: Query was selected to stop by OvercommitTracker. (MEMORY_LIMIT_EXCEEDED)",
  },
] as const;

/** One refusal per limit, in the server's words: only the code is the same in each. */
const TOO_MANY_QUERIES = [
  "Too many simultaneous queries. Maximum: 147",
  "Too many simultaneous select queries. Maximum: 100, current: 100",
  "Too many simultaneous insert queries. Maximum: 100, current: 100",
  "Too many simultaneous queries for user app. Current: 100, maximum: 100",
].map((reason) => ({
  code: "202",
  message: `Code: 202. DB::Exception: ${reason}. (TOO_MANY_SIMULTANEOUS_QUERIES) (version 26.3.1)`,
}));

const ASYNC_INSERT = {
  async_insert: 1,
  wait_for_async_insert: 1,
  async_insert_deduplicate: 0,
} as const;

let server: Server;
let url: string;
let requests = 0;
let answers: { code: string; message: string }[] = [];
/** The rows of each insert the server took. */
let written: string[][] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      requests += 1;
      const failure = answers.shift();
      if (failure) {
        response.statusCode = 500;
        response.setHeader("X-ClickHouse-Exception-Code", failure.code);
        response.end(failure.message);
        return;
      }
      if (body.includes("EventId")) written.push(body.trim().split("\n"));
      response.setHeader("Content-Type", "application/x-ndjson");
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port was bound.");
  url = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests = 0;
  answers = [];
  written = [];
});

const probe = {
  tenantId: "project-1",
  sql: "SELECT 1",
  // A probe statement that reads no tenant table.
  SKIP_TENANT_CHECK: true,
} as const;

describe("given a process that built its ClickHouse member", () => {
  for (const { label, message } of MEMORY_ERRORS) {
    describe(`when a read fails over the memory limit with ${label}`, () => {
      /** @scenario "A query over the memory limit is not retried in place" */
      it("fails on the first attempt without retrying it", async () => {
        answers = [
          { code: "241", message },
          { code: "241", message },
        ];
        const member = buildClickHouse({ config: { url }, directory });
        try {
          const rejection = await member.value.query(probe).catch((error: unknown) => error);
          expect(rejection).toBeInstanceOf(Error);
        } finally {
          await member.close?.();
        }

        expect(requests).toBe(1);
      });
    });
  }

  describe.each(TOO_MANY_QUERIES)("when a read is refused with $message", (refusal) => {
    /** @scenario "A statement ClickHouse has no room for is retried in place" */
    it("retries it in place and answers", async () => {
      answers = [refusal];
      const member = buildClickHouse({ config: { url }, directory });
      try {
        await member.value.query(probe);
      } finally {
        await member.close?.();
      }

      expect(requests).toBe(2);
    });
  });

  describe("when inserts are refused for too many simultaneous queries", () => {
    const insert = (member: ReturnType<typeof buildClickHouse>, id: number) =>
      member.value.insert({
        tenantId: "project-1",
        table: "event_log",
        rows: [{ TenantId: "project-1", EventId: `event-${id}` }],
        settings: ASYNC_INSERT,
      });

    /** @scenario "A statement ClickHouse has no room for is retried in place" */
    it.each(TOO_MANY_QUERIES)("sends one again after $message", async (refusal) => {
      answers = [refusal];
      const member = buildClickHouse({ config: { url }, directory });
      try {
        await insert(member, 1);
      } finally {
        await member.close?.();
      }

      expect(requests).toBe(2);
      expect(written).toEqual([[expect.stringContaining("event-1")]]);
    });

    /** @scenario "A statement ClickHouse has no room for is retried in place" */
    it("sends the inserts that joined one statement again, each row once", async () => {
      answers = TOO_MANY_QUERIES.slice(0, 2);
      const member = buildClickHouse({ config: { url, maxConcurrentStatements: 1 }, directory });
      try {
        await Promise.all([1, 2, 3].map((id) => insert(member, id)));
      } finally {
        await member.close?.();
      }

      expect(requests).toBe(4);
      expect(written).toEqual([
        [expect.stringContaining("event-1")],
        [expect.stringContaining("event-2"), expect.stringContaining("event-3")],
      ]);
    });

    /** @scenario "A statement ClickHouse has no room for is retried in place" */
    it("gives up after five attempts", { timeout: 20_000 }, async () => {
      answers = Array.from({ length: 6 }, () => ({ ...TOO_MANY_QUERIES[0]! }));
      const member = buildClickHouse({ config: { url }, directory });
      try {
        await expect(insert(member, 1)).rejects.toThrow("Too many simultaneous queries");
      } finally {
        await member.close?.();
      }

      expect(requests).toBe(5);
      expect(written).toEqual([]);
    });
  });
});
