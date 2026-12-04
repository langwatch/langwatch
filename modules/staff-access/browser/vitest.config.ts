import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "jsdom",
  // One file stands in for Web Push; a shared registry would hand the others its real module.
  isolate: true,
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    // Dialogs and a typed confirmation driven through real user events: a Chakra overlay
    // under a loaded worker pool is slow, not broken.
    testTimeout: 30_000,
  },
});
