/** @see specs/observability/ai-error-content.feature */
import type * as childProcess from "node:child_process";

import type * as clickhouse from "@clickhouse/client";
import type * as observability from "@langwatch/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => vi.fn());
const TOO_FEW =
  "Code: 285. DB::Exception: Number of alive replicas (1) is less than requested quorum (3/3).";

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), { error: logged });
  return { ...actual, createLogger };
});

// The run asks only where goose is, and stops before it starts it.
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawnSync: () => ({ status: 0, stdout: "/usr/local/bin/goose" }),
}));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<typeof clickhouse>()),
  createClient: () => ({
    query: async () => ({ json: async () => [{ engine: "Atomic" }] }),
    command: async ({ query }: { query: string }) => {
      if (query.startsWith("INSERT")) throw new Error(TOO_FEW);
    },
    close: async () => undefined,
    ping: async () => ({ success: true }),
  }),
}));

import { runMigrations } from "../goose.migration-runner.ts";

describe("given a cluster with fewer live replicas than a write waits for", () => {
  beforeEach(() => logged.mockClear());

  describe("when the migration run fails on it", () => {
    /** @scenario "A migration that failed on too few replicas logs their counts" */
    it("logs how many are alive, how many it needs and the phase", async () => {
      await expect(
        runMigrations({ connectionUrl: "http://localhost:8123/langwatch", waitSeconds: 0 }),
      ).rejects.toMatchObject({ phase: "bootstrap" });

      expect(logged).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          phase: "bootstrap",
          replicas: "1 of 3 replicas are alive, 2 missing",
        }),
        expect.any(String),
      );
    });
  });
});
