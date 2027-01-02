// The testReads rows against what the suites run, bound to
// specs/ci/package-suites-reach.feature: a package with no row for a file keeps its suites
// out of a pull request that changes only that file.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { reads, testsNotRead } from "../test-reads-plugin.mjs";
import { memberRoots } from "../workspace-members.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));

const readsPath = ({ name, path }) => (reads[name] ?? []).some((glob) => matchesGlob(path, glob));

/** The packages whose test files hold `text`, by name. */
const packagesWhoseTestsHold = ({ text }) =>
  memberRoots(root)
    .filter((member) => existsSync(join(root, member, "src")))
    .filter((member) =>
      readdirSync(join(root, member, "src"), { recursive: true })
        .filter((file) => file.includes("__tests__") && file.endsWith(".ts"))
        .some((file) => readFileSync(join(root, member, "src", file), "utf8").includes(text)),
    )
    .map((member) => JSON.parse(readFileSync(join(root, member, "package.json"), "utf8")).name)
    .toSorted();

void describe("given the packages whose tests start another workspace program", () => {
  void describe("when the upgrade program in apps/tasks changes", () => {
    /** @scenario "A change to the upgrade program reaches every suite that starts it" */
    void it("reaches the api's and the worker's suites, and any other that starts it", () => {
      const starters = packagesWhoseTestsHold({ text: "TASKS_APP_DIRECTORY" });
      assert.deepEqual(
        starters.filter((name) => ["@langwatch/platform-api", "@langwatch/worker"].includes(name)),
        ["@langwatch/platform-api", "@langwatch/worker"],
      );
      for (const name of starters) {
        for (const path of ["apps/tasks/src/main.ts", "apps/tasks/prisma.config.ts"]) {
          assert.ok(readsPath({ name, path }), `${name} has no testReads row for ${path}`);
        }
      }
    });
  });

  void describe("when a row is written", () => {
    /** @scenario "A change to the upgrade program reaches every suite that starts it" */
    void it("keeps slashes out of braces, which the reach does not match", () => {
      const globs = Object.values(reads).flat();
      assert.deepEqual(
        globs.filter((glob) => /\{[^}]*\/[^}]*\}/.test(glob)),
        [],
      );
    });
  });

  void describe("when a row leaves out the test files its scans skip", () => {
    /** @scenario "A package that scans source but skips test files is not reached by one" */
    void it("holds every test file the api's own tests name, by its path", () => {
      const row = reads["@langwatch/platform-api"];
      const folder = join(root, "apps/api/src");
      const named = readdirSync(folder, { recursive: true })
        .filter((file) => file.endsWith(".ts"))
        .flatMap((file) =>
          [
            ...readFileSync(join(folder, file), "utf8").matchAll(
              /["'`][./]*((?:modules|enterprise|packages)\/[^"'`*\s]+)["'`]/g,
            ),
          ].map(([, path]) => path),
        )
        .filter((path) =>
          testsNotRead["@langwatch/platform-api"].some((glob) => matchesGlob(path, glob)),
        );
      assert.ok(
        named.length > 0,
        "the api names no test file: drop its testsNotRead row's exception",
      );
      for (const path of named) assert.ok(row.includes(path), `${path} has no row of its own`);
    });

    /** @scenario "A package that scans source but skips test files is not reached by one" */
    void it("is true of both scans of the api", () => {
      const source = (file) => readFileSync(join(root, "apps/api/src/__tests__", file), "utf8");
      const walk = source("project-filter.invariant.integration.test.ts");
      assert.match(walk, /\["__tests__", .*\]\.includes\(entry\.name\)\) continue;/);
      assert.match(walk, /entry\.name\.includes\("\.test\."\)\) continue;/);
      const scan = /const EXCLUDED_SOURCE =\s+\/(.+)\/;/.exec(
        source("trace-vocabulary-scan.fixture.ts"),
      );
      assert.ok(scan, "EXCLUDED_SOURCE is gone");
      const excluded = new RegExp(scan[1]);
      for (const path of [
        "packages/a/src/__tests__/b.ts",
        "modules/a/process/src/b.unit.test.ts",
      ]) {
        assert.ok(excluded.test(path), path);
      }
    });
  });

  void describe("when the start script of the worker or the browser application changes", () => {
    /** @scenario "A change to another application's start script reaches the api's suites" */
    void it("reaches the api's suites", () => {
      for (const path of ["apps/worker/package.json", "apps/ui/package.json"]) {
        assert.ok(readsPath({ name: "@langwatch/platform-api", path }), path);
      }
    });
  });

  void describe("when an API reference page or the docs navigation changes", () => {
    /** @scenario "A change to an API reference page reaches the api's suites" */
    void it("reaches the api's suites", () => {
      for (const path of ["docs/docs.json", "docs/api-reference/traces/overview.mdx"]) {
        assert.ok(readsPath({ name: "@langwatch/platform-api", path }), path);
      }
    });
  });
});
