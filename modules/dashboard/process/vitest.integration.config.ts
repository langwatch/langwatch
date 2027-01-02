import { defineModuleVitestConfig } from "@langwatch/vitest-config";

/**
 * Integration lane: `*.integration.test.ts` and the repository contract
 * suites under `src/`. Needs Postgres — persistence suites assert real rows,
 * and contract suites run against Prisma too, so the two answers are comparable.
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
