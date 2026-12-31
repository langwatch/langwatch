import { defineModuleVitestConfig } from "@langwatch/vitest-config";

/**
 * Integration lane: `*.integration.test.ts` and the repository contract
 * suites under `src/`. Needs Postgres at `LANGWATCH_TEST_DATABASE_URL` — both
 * the Prisma and memory cases run here, which is what makes the two comparable.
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
