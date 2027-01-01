import { defineConfig } from "vitest/config";

// Every file makes its own databases and drops them, so files run beside each other: two at a
// time from the launcher's count, three in CI. An exported count other than two stands.
// @langwatch/test-harness has a helper for this, but it depends on this package.
if (process.env.CI === "true" && (process.env.VITEST_MAX_WORKERS ?? "2") === "2") {
  process.env.VITEST_MAX_WORKERS = "3";
}

/**
 * Integration lane: `*.integration.test.ts` under `src/`. The schema-lock file spawns real
 * processes and the aggregating-dimension file reads a migrated ClickHouse back.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    include: ["src/**/*.integration.test.ts"],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    teardownTimeout: 30_000,
  },
});
