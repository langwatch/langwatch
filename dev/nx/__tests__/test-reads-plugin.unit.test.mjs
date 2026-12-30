// The testReads rows against what the suites run, bound to
// specs/ci/package-suites-reach.feature: a package with no row for a file keeps its suites
// out of a pull request that changes only that file.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { reads } from "../test-reads-plugin.mjs";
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

  void describe("when an API reference page or the docs navigation changes", () => {
    /** @scenario "A change to an API reference page reaches the api's suites" */
    void it("reaches the api's suites", () => {
      for (const path of ["docs/docs.json", "docs/api-reference/traces/overview.mdx"]) {
        assert.ok(readsPath({ name: "@langwatch/platform-api", path }), path);
      }
    });
  });
});
