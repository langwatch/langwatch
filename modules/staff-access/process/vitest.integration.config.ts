import { withdrawWorkerCountOverride } from "@langwatch/test-harness/integration-file-concurrency";
import { defineModuleVitestConfig } from "@langwatch/vitest-config";

// The Postgres suites share the test operators and the kill switch revokes every live row, so
// files run one at a time; a VITEST_MAX_WORKERS export would outrank fileParallelism: false.
withdrawWorkerCountOverride(process.env);

/**
 * Integration lane: `*.integration.test.ts` and the repository contract suite
 * under `src/`. The contract suite runs against Prisma when
 * `LANGWATCH_TEST_DATABASE_URL` is set, and against the memory twin either way.
 */
export default defineModuleVitestConfig({
  kind: "node",
  // The files that mock modules run isolated; the others share a worker's modules.
  isolate: true,
  test: {
    include: ["src/**/*.integration.test.ts", "src/**/*.contract.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
  },
});
