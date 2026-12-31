import { withdrawWorkerCountOverride } from "@langwatch/test-harness/integration-file-concurrency";
import { defineConfig } from "vitest/config";

// The live suites share one Redis queue: two at once take each other's jobs.
withdrawWorkerCountOverride(process.env);

/**
 * The integration lane: every `*.integration.test.ts`, which `vitest.config.ts` excludes.
 * The live suites need Postgres, Redis and ClickHouse at `LANGWATCH_TEST_*` and skip without.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    // The live suites upgrade one database at boot, so two at once wait on its lease.
    fileParallelism: false,
    // One process runs every suite, so the api's modules load once and the database is upgraded
    // once. A `vi.mock` finds its module loaded already: spy on the export instead.
    isolate: false,
    pool: "forks",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    teardownTimeout: 30_000,
  },
});
