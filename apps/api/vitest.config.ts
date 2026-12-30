import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "node",
  test: {
    fsModuleCache: true,
    watch: false,
    // vitest.integration.config.ts owns these.
    exclude: ["**/node_modules/**", "**/dist/**", "src/**/*.integration.test.ts"],
    testTimeout: 10_000,
  },
});
