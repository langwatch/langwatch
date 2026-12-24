import { defineConfig } from "vitest/config";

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
    pool: "forks",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    teardownTimeout: 30_000,
  },
});
