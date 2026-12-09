/**
 * `langwatch query run --page-by keyset` over a real HTTP server standing in for
 * `POST /api/v1/query`: the real query client walks the pages, and the notes of every
 * page reach stderr once each. @see specs/lwql/slow-queries.feature
 */
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_MODE_ENV_VARS } from "../../../utils/output";

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "sk-lw-keysetnotes",
    source: "env",
    endpoint: process.env.LANGWATCH_ENDPOINT,
    projectId: "project-1",
  })),
}));

vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    fail: vi.fn(),
  }),
}));

import { runQueryCommand } from "../run";

const KEYSET_SQL =
  "SELECT TraceId AS after_id, OccurredAt AS after_ts FROM analytics.traces " +
  "WHERE (OccurredAt, TraceId) > ({after_ts:DateTime64(3)}, {after_id:String}) " +
  "ORDER BY OccurredAt, TraceId LIMIT 2";

const UNBOUNDED = {
  code: "UNBOUNDED_TIME_RANGE",
  message: "It reads traces with no time range, so it covers the whole history.",
};
const slowNote = (seconds: string) => ({
  code: "SLOW_QUERY",
  message: `Slow query: the database spent ${seconds} s on it and read 4.2 GB in 310,000,000 rows.`,
});

const page = ({
  rows,
  diagnostics,
}: {
  rows: { after_id: string; after_ts: string }[];
  diagnostics: unknown[];
}) => ({
  columns: [
    { name: "after_id", type: "String" },
    { name: "after_ts", type: "DateTime64(3)" },
  ],
  rows,
  statistics: { elapsedMs: 4, rowsRead: 2, bytesRead: 10, rowsReturned: rows.length },
  truncated: false,
  followsTimeWindow: false,
  followsGranularity: false,
  diagnostics,
});

/** Three pages: the first two share a note, the second and the empty third are each slow. */
const PAGES = [
  page({
    rows: [
      { after_id: "t1", after_ts: "2026-09-01 00:00:00.000" },
      { after_id: "t2", after_ts: "2026-09-02 00:00:00.000" },
    ],
    diagnostics: [UNBOUNDED],
  }),
  page({
    rows: [
      { after_id: "t3", after_ts: "2026-09-03 00:00:00.000" },
      { after_id: "t4", after_ts: "2026-09-04 00:00:00.000" },
    ],
    diagnostics: [UNBOUNDED, slowNote("6.1")],
  }),
  page({ rows: [], diagnostics: [UNBOUNDED, slowNote("7.3")] }),
];

let server: http.Server;
const requests: { authorization?: string; body: Record<string, any> }[] = [];
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.method !== "POST" || req.url?.split("?")[0] !== "/api/v1/query") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      requests.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(PAGES[requests.length - 1] ?? page({ rows: [], diagnostics: [] })));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

beforeEach(() => {
  requests.length = 0;
  for (const name of [...AGENT_MODE_ENV_VARS, "LANGWATCH_ENDPOINT", "LANGWATCH_API_KEY"]) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.LANGWATCH_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.LANGWATCH_API_KEY = "sk-lw-keysetnotes";
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.restoreAllMocks();
});

describe("given a keyset walk whose pages carry overlapping notes", () => {
  describe("when langwatch query run writes JSON lines", () => {
    /** @scenario "A keyset walk prints the notes of every page once" */
    it("writes every row and prints each distinct note of every page once on stderr", async () => {
      const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" });

      expect(requests.map(({ body }) => body.parameters)).toEqual([
        { after_ts: "1970-01-01 00:00:00.000", after_id: "" },
        { after_ts: "2026-09-02 00:00:00.000", after_id: "t2" },
        { after_ts: "2026-09-04 00:00:00.000", after_id: "t4" },
      ]);
      const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      expect(written.trim().split("\n")).toHaveLength(4);
      const notes = stderr.mock.calls
        .map(([chunk]) => String(chunk))
        .filter((line) => line.startsWith('{"diagnostics"'));
      expect(notes).toEqual([
        `${JSON.stringify({ diagnostics: [UNBOUNDED, slowNote("6.1"), slowNote("7.3")] })}\n`,
      ]);
    });
  });
});
