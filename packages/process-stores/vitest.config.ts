import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "node",
  isolate: true,
  // Reads the zeros a counter writes when its module loads; another suite's reset clears them.
  alsoIsolate: ["src/__tests__/private-dataplane-refusal.unit.test.ts"],
  test: {
    watch: false,
    testTimeout: 10_000,
  },
});
