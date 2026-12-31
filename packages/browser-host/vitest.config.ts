import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "jsdom",
  // Two suites replace modules with vi.mock, so each file needs its own registry.
  isolate: true,
  // Its tests give real work, sealing a row or asking over a channel, a few milliseconds to land.
  clock: "real",
  // Leaves posthog-js listening on the window, with a stand-in `fetch` and recorder.
  alsoIsolate: ["src/__tests__/posthog-masking.integration.test.ts"],
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    testTimeout: 30_000,
  },
});
