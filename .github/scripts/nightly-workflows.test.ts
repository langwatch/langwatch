// What the nightly suite's workflow files promise about when they run and what
// they may cancel. Line-based, like the other guards here: the CI scripts job
// installs nothing, so there is no YAML library to lean on.
// Spec: specs/ci/nightly-suite.feature

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { blockUnder } from "./guard-path-filters.ts";
import { jobBlocks } from "./guard-pull-request-target.ts";

const workflows = join(import.meta.dirname, "..", "workflows");
const read = (name: string): string => readFileSync(join(workflows, name), "utf8");

/** The keys directly under the top-level `on:`, two spaces in. */
const triggers = (text: string): string[] => {
  const block = /^on:\n((?:(?: {2}.*|\s*)\n)+)/m.exec(text)?.[1] ?? "";
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
};

const ABSORBED: Record<string, string[]> = {
  "codebase-health.yml": ["workflow_dispatch"],
  "migration-compat.yml": ["pull_request", "workflow_dispatch"],
  "npx-server-smoke.yml": ["workflow_dispatch", "push"],
  "gateway-matrix.yaml": ["workflow_dispatch", "pull_request"],
};

const LEVEL = { none: 0, read: 1, write: 2 } as const;

/**
 * Every `permissions:` map in a file, top-level and per job, merged to the highest level asked per
 * scope. Throws on a map it cannot read in full, so a stray line never reads as "asks for nothing".
 */
const requested = (text: string): Map<string, keyof typeof LEVEL> => {
  const asked = new Map<string, keyof typeof LEVEL>();
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const key = /^( *)permissions:(.*)$/.exec(line);
    if (!key) return;
    assert.match(
      key[2],
      /^\s*(?:#.*)?$/,
      `a \`permissions:\` key is not followed by a map: ${line}`,
    );
    // Comments may sit at any indent, so only a line with content ends the map.
    const map = blockUnder(lines, index, key[1].length).filter((next) => {
      const trimmed = next.trim();
      return trimmed !== "" && !trimmed.startsWith("#");
    });
    const entries = map.flatMap((entry) => {
      const match = /^\s+([a-z-]+): (none|read|write)$/.exec(entry);
      return match ? [match] : [];
    });
    assert.ok(map.length > 0, `a \`permissions:\` key is not followed by a map: ${line}`);
    assert.equal(
      entries.length,
      map.length,
      `unreadable line in a permissions map:\n${map.join("\n")}`,
    );
    for (const [, scope, level] of entries) {
      const have = asked.get(scope) ?? "none";
      if (LEVEL[level as keyof typeof LEVEL] > LEVEL[have]) {
        asked.set(scope, level as keyof typeof LEVEL);
      }
    }
  });
  return asked;
};

/**
 * The jobs of nightly.yml that call a reusable workflow: job name -> called file and the job's own
 * grant.
 */
const calls = (
  text: string,
): { job: string; file: string; granted: Map<string, keyof typeof LEVEL> }[] =>
  jobBlocks(text.split("\n")).flatMap(({ name: job, lines }) => {
    const block = lines.join("\n");
    const file = /^ +uses: \.\/\.github\/workflows\/(\S+)/m.exec(block)?.[1];
    if (!file) return [];
    return [{ job, file, granted: requested(block) }];
  });

void describe("given the nightly workflow", () => {
  const nightly = read("nightly.yml");

  void describe("when its triggers are read", () => {
    /** @scenario "The nightly starts at 01:00 UTC and can be started by hand" */
    void it("is scheduled at 01:00 UTC and can be dispatched", () => {
      assert.deepEqual(triggers(nightly).toSorted(), ["schedule", "workflow_dispatch"]);
      assert.match(nightly, /^ {4}- cron: "0 1 \* \* \*"$/m);
    });
  });

  void describe("when the workflows it absorbed are read", () => {
    /** @scenario "The older nightly workflows run inside it and no longer schedule themselves" */
    void it("calls each, none schedules itself, and each keeps its other triggers", () => {
      for (const [name, kept] of Object.entries(ABSORBED)) {
        const own = triggers(read(name));
        assert.ok(own.includes("workflow_call"), `${name} is not reusable`);
        assert.ok(!own.includes("schedule"), `${name} still schedules itself`);
        for (const trigger of kept) assert.ok(own.includes(trigger), `${name} lost ${trigger}`);
        assert.match(
          nightly,
          new RegExp(`uses: \\./\\.github/workflows/${name.replace(".", "\\.")}$`, "m"),
        );
      }
    });
  });

  void describe("when the concurrency settings are read", () => {
    /** @scenario "A nightly run never cancels another run" */
    void it("has no cancelling group, and a called one cancels only for a pull request or push", () => {
      assert.doesNotMatch(nightly, /^concurrency:/m);
      assert.doesNotMatch(nightly, /cancel-in-progress: true/);
      for (const name of Object.keys(ABSORBED)) {
        const setting = /^ {2}cancel-in-progress: (.+)$/m.exec(read(name))?.[1] ?? "false";
        const onlyForPullRequestsOrPushes =
          setting === "false" || /github\.event_name == '(pull_request|push)'/.test(setting);
        assert.ok(onlyForPullRequestsOrPushes, `${name} cancels with ${setting}`);
      }
    });
  });

  void describe("when the permissions of each call are read", () => {
    /** @scenario "Each nightly call grants every permission its called workflow asks for" */
    void it("grants at least what the called workflow's jobs request", () => {
      const found = calls(nightly);
      assert.ok(found.length >= Object.keys(ABSORBED).length, "no calls found");
      for (const { job, file, granted } of found) {
        for (const [scope, level] of requested(read(file))) {
          const has = granted.get(scope) ?? "none";
          assert.ok(
            LEVEL[has] >= LEVEL[level],
            `${job} grants ${scope}: ${has} but ${file} requests ${scope}: ${level}`,
          );
        }
      }
    });
  });
});

/** One job's block of a workflow: from its key, two spaces in, to the next job's. */
const jobBlock = (text: string, job: string): string =>
  new RegExp(`^ {2}${job}:\\n((?:(?: {3,}.*|\\s*)\\n)+)`, "m").exec(text)?.[1] ?? "";

void describe("given the nightly flaky-test hunt", () => {
  const hunt = jobBlock(read("nightly.yml"), "flaky-hunt");

  void describe("when its legs are read", () => {
    /** @scenario "The nightly flaky-test hunt runs browser suites on a leg of their own" */
    void it("runs the numbered shards without browser suites and one browser leg per run", () => {
      const shards = /^ {8}shard: \[([\d, ]+)\]$/m.exec(hunt)?.[1].split(",") ?? [];
      const runs = /^ {8}run: \[([\d, ]+)\]$/m.exec(hunt)?.[1].split(",").map(Number) ?? [];
      assert.ok(shards.length > 1, "the hunt lists no shards");
      assert.match(hunt, new RegExp(`^ {8}total: \\[${shards.length}\\]$`, "m"));
      assert.match(hunt, /^ {8}lanes: \[no-browser\]$/m);
      const browserRuns = [
        ...hunt.matchAll(/^ {10}- shard: browser\n {12}lanes: browser\n {12}run: (\d+)$/gm),
      ].map((match) => Number(match[1]));
      assert.deepEqual(
        browserRuns.toSorted((a, b) => a - b),
        runs.toSorted((a, b) => a - b),
        "one browser leg per run index",
      );
      assert.match(hunt, /^ {10}PACKAGE_SUITES_LANES: \$\{\{ matrix\.lanes \}\}$/m);
      assert.match(
        hunt,
        /^ {10}PACKAGE_SUITES_SHARD: \$\{\{ matrix\.lanes != 'browser' && format\('\{0\}\/\{1\}', matrix\.shard, matrix\.total\) \|\| '' \}\}$/m,
      );
      assert.match(
        hunt,
        /^ {10}name: flaky-results-\$\{\{ matrix\.shard \}\}-\$\{\{ matrix\.run \}\}$/m,
      );
    });
  });
});

void describe("given the workflows that run the package suites", () => {
  /** @scenario "CI sets the leg deadline from the job's timeout" */
  void it("sets the leg deadline to the job's timeout less setup and margin", () => {
    const ci = jobBlock(read("langwatch-app-ci.yml"), "package-suites");
    const hunt = jobBlock(read("nightly.yml"), "flaky-hunt");
    assert.match(ci, /^ {4}timeout-minutes: 45$/m);
    assert.match(ci, /^ {10}PACKAGE_SUITES_LEG_DEADLINE_SECONDS: "2280"$/m);
    assert.match(hunt, /^ {4}timeout-minutes: 60$/m);
    assert.match(hunt, /^ {10}PACKAGE_SUITES_LEG_DEADLINE_SECONDS: "3180"$/m);
  });
});
