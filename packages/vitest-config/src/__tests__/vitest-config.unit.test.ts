import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BROWSER_TEST_GLOB,
  defineModuleVitestConfig,
  moduleVitestTestOptions,
} from "../vitest-config.ts";

// An empty root, so asking for isolation has no test files to split.
const root = mkdtempSync(join(tmpdir(), "vitest-config-"));

afterEach(() => void vi.unstubAllEnvs());

describe("moduleVitestTestOptions", () => {
  describe("given the node kind", () => {
    it("runs without isolation on a forks pool", () => {
      const test = moduleVitestTestOptions({ kind: "node" });

      expect(test?.environment).toBe("node");
      expect(test?.isolate).toBe(false);
      expect(test?.pool).toBe("forks");
    });

    it("turns on the on-disk transform cache", () => {
      expect(moduleVitestTestOptions({ kind: "node" })?.fsModuleCache).toBe(true);
    });

    it("keeps files running in parallel and never watches", () => {
      const test = moduleVitestTestOptions({ kind: "node" });

      expect(test?.fileParallelism).toBe(true);
      expect(test?.watch).toBe(false);
    });

    it("excludes node_modules and dist by default", () => {
      expect(moduleVitestTestOptions({ kind: "node" })?.exclude).toEqual([
        "**/node_modules/**",
        "**/dist/**",
        BROWSER_TEST_GLOB,
      ]);
    });

    it("gives a hook a minute, so a slow first Postgres connection does not fail the suite", () => {
      expect(moduleVitestTestOptions({ kind: "node" })?.hookTimeout).toBe(60_000);
      expect(moduleVitestTestOptions({ kind: "unit" })?.hookTimeout).toBe(60_000);
    });

    it("omits include, testTimeout and dir when unasked, and sets up only the logger and the timer guard", () => {
      const test = moduleVitestTestOptions({ kind: "node" }) ?? {};

      expect("include" in test).toBe(false);
      expect(test.setupFiles).toEqual([
        expect.stringMatching(/logger-setup\.ts$/),
        expect.stringMatching(/timer-guard\.ts$/),
      ]);
      expect("testTimeout" in test).toBe(false);
      expect("dir" in test).toBe(false);
    });
  });

  describe("given the jsdom kind", () => {
    it("selects the jsdom environment and leaves isolation off like every kind", () => {
      const test = moduleVitestTestOptions({ kind: "jsdom" });

      expect(test?.environment).toBe("jsdom");
      expect(test?.isolate).toBe(false);
    });

    it("keeps vitest's own hook timeout, as no jsdom suite opens a datastore", () => {
      expect("hookTimeout" in (moduleVitestTestOptions({ kind: "jsdom" }) ?? {})).toBe(false);
    });

    /** @scenario "A jsdom suite skips waits unless it asks for real time" */
    it("skips waits, unless the suite asks for real time or fast mode is off", () => {
      const skipping = expect.arrayContaining([
        expect.stringMatching(/fast-forward-clock\.ts$/),
      ]) as unknown;

      expect(moduleVitestTestOptions({ kind: "jsdom" })?.setupFiles).toEqual(skipping);
      expect(moduleVitestTestOptions({ kind: "jsdom", clock: "real" })?.setupFiles).not.toEqual(
        skipping,
      );
      vi.stubEnv("LANGWATCH_VITEST_FAST", "0");
      expect(moduleVitestTestOptions({ kind: "jsdom" })?.setupFiles).not.toEqual(skipping);
    });
  });

  describe("given fast mode collapses the run onto one worker", () => {
    it("asks for a single worker through maxWorkers, not the removed poolOptions", () => {
      const test = moduleVitestTestOptions({ kind: "node" }) ?? {};

      expect(test.maxWorkers).toBe(1);
      expect("poolOptions" in test).toBe(false);
    });

    it("leaves the worker count alone when the suite keeps isolation", () => {
      const test = moduleVitestTestOptions({ kind: "node", isolate: true, root }) ?? {};

      expect("maxWorkers" in test).toBe(false);
    });
  });

  describe("when the caller overrides the defaults", () => {
    it("honours an explicit isolate over the kind's default", () => {
      expect(moduleVitestTestOptions({ kind: "node", isolate: true, root })?.isolate).toBe(true);
      expect(moduleVitestTestOptions({ kind: "jsdom", isolate: false })?.isolate).toBe(false);
    });

    it("carries include, exclude, setupFiles, testTimeout and dir through", () => {
      const test = moduleVitestTestOptions({
        kind: "node",
        include: ["tests/**/*.test.ts"],
        exclude: ["**/fixtures/**"],
        setupFiles: ["./vitest.setup.ts"],
        testTimeout: 30_000,
        dir: "src",
      });

      expect(test?.include).toEqual(["tests/**/*.test.ts"]);
      expect(test?.exclude).toEqual(["**/fixtures/**", BROWSER_TEST_GLOB]);
      expect(test?.setupFiles).toEqual([
        expect.stringMatching(/logger-setup\.ts$/),
        expect.stringMatching(/timer-guard\.ts$/),
        "./vitest.setup.ts",
      ]);
      expect(test?.testTimeout).toBe(30_000);
      expect(test?.dir).toBe("src");
    });

    it("merges an escape-hatch test block over everything else", () => {
      const test = moduleVitestTestOptions({
        kind: "node",
        test: { pool: "threads", globals: true },
      });

      expect(test?.pool).toBe("threads");
      expect(test?.globals).toBe(true);
      expect(test?.fsModuleCache).toBe(true);
    });

    it("adds a test block's setupFiles after the guards instead of replacing them", () => {
      const listed = moduleVitestTestOptions({
        kind: "unit",
        setupFiles: ["./vitest.setup.ts"],
        test: { setupFiles: ["./src/__tests__/setup.ts"] },
      });
      const single = moduleVitestTestOptions({
        kind: "jsdom",
        test: { setupFiles: "./src/__tests__/setup.ts" },
      });

      expect(listed?.setupFiles).toEqual([
        expect.stringMatching(/logger-setup\.ts$/),
        expect.stringMatching(/timer-guard\.ts$/),
        expect.stringMatching(/console-guard\.ts$/),
        "./vitest.setup.ts",
        "./src/__tests__/setup.ts",
      ]);
      expect(single?.setupFiles).toEqual([
        expect.stringMatching(/logger-setup\.ts$/),
        expect.stringMatching(/timer-guard\.ts$/),
        expect.stringMatching(/fast-forward-clock\.ts$/),
        "./src/__tests__/setup.ts",
      ]);
    });
  });
});

describe("defineModuleVitestConfig", () => {
  it("wraps the options in a vitest config object", () => {
    expect(defineModuleVitestConfig({ kind: "node" })).toEqual({
      plugins: [expect.objectContaining({ name: "langwatch:setup-files-cache-key" })],
      test: moduleVitestTestOptions({ kind: "node" }),
    });
  });
});
