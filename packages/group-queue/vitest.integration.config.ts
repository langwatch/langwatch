import { raiseWorkerCountInCI } from "@langwatch/test-harness/integration-file-concurrency";
import { configDefaults, defineConfig } from "vitest/config";

// Its files mostly wait on queue timers, and each keeps to a queue name of its own.
// Spec: specs/ci/package-suite-integration-lane.feature
raiseWorkerCountInCI({ env: process.env, workers: 3 });

/**
 * Integration lane: `*.integration.test.ts` under `src/`, excluded from the
 * unit lane. Needs Redis — the blob lease, blob sweeper and gq2 suites drive
 * the real queue against it. The memory-cap suite runs alone after it.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    include: ["src/**/*.integration.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      "src/__tests__/memory-cap-script-flags.integration.test.ts",
    ],
    pool: "forks",
    fileParallelism: true,
    maxWorkers: 2,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
  },
});
