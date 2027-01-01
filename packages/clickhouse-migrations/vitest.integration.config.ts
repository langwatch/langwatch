import { configDefaults, defineConfig } from "vitest/config";

// Every file makes its own databases and drops them, so files run beside each other: two at a
// time from the launcher's count, three in CI. An exported count other than two stands.
// @langwatch/test-harness has a helper for this, but it depends on this package.
if (process.env.CI === "true" && (process.env.VITEST_MAX_WORKERS ?? "2") === "2") {
  process.env.VITEST_MAX_WORKERS = "3";
}

const INTEGRATION_FILES = "src/**/*.integration.test.ts";

/**
 * Checks what a row in the server's insert buffer meets when a move closes. Every other move
 * flushes that buffer for the whole server, so this file runs once the others have ended.
 */
const NEEDS_THE_INSERT_BUFFER = "src/__tests__/organization-move-fence.integration.test.ts";

/**
 * Integration lane: `*.integration.test.ts` under `src/`. The schema-lock file spawns real
 * processes and the aggregating-dimension file reads a migrated ClickHouse back.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    pool: "forks",
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    teardownTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: "side-by-side",
          include: [INTEGRATION_FILES],
          exclude: [...configDefaults.exclude, NEEDS_THE_INSERT_BUFFER],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "insert-buffer",
          include: [NEEDS_THE_INSERT_BUFFER],
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
