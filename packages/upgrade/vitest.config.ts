import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "node",
  // Two suites replace modules with vi.mock, so each needs its own registry.
  isolate: true,
  exclude: ["**/node_modules/**", "**/dist/**", "src/**/*.integration.test.ts"],
  test: {
    watch: false,
    testTimeout: 10_000,
  },
});
