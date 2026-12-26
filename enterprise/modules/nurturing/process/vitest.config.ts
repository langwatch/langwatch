import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "node",
  // Runs the files that mock modules in their own registry: in a shared one, an earlier import
  // leaves the app bound to the real logger and the mock never applies.
  isolate: true,
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
