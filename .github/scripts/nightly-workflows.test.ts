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
  "npx-server-smoke.yml": ["workflow_dispatch"],
  "gateway-matrix.yaml": ["workflow_dispatch"],
};

/** The Monday schedule, the one that also runs the flaky-test hunt. */
const WEEKLY = "0 1 * * 1";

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
    void it("is scheduled at 01:00 UTC on each day once and can be dispatched", () => {
      assert.deepEqual(triggers(nightly).toSorted(), ["schedule", "workflow_dispatch"]);
      const crons = [...nightly.matchAll(/^ {4}- cron: "(.+)"$/gm)].map((match) => match[1]);
      assert.deepEqual(crons, [WEEKLY, "0 1 * * 0,2-6"]);
    });

    /** @scenario "The flaky-test hunt runs on Mondays and on a manual run" */
    void it("starts the hunt and its report from the Monday schedule only", () => {
      const gate = `github.event_name != 'schedule' || github.event.schedule == '${WEEKLY}'`;
      const jobs = jobBlocks(nightly.split("\n"));
      for (const id of ["flaky-hunt", "flaky-report"]) {
        const block = jobs.find(({ name }) => name === id)?.lines.join("\n") ?? "";
        assert.ok(block.includes(gate), `${id} does not wait for Monday`);
      }
    });
  });

  void describe("when the workflows it absorbed are read", () => {
    /** @scenario "The older nightly workflows run inside it and no longer schedule themselves" */
    void it("calls each, none schedules itself, and each keeps only its other triggers", () => {
      for (const [name, kept] of Object.entries(ABSORBED)) {
        const own = triggers(read(name));
        assert.ok(own.includes("workflow_call"), `${name} is not reusable`);
        assert.ok(!own.includes("schedule"), `${name} still schedules itself`);
        assert.deepEqual(
          own.filter((trigger) => trigger !== "workflow_call").toSorted(),
          kept,
          `${name} starts on its own for something else`,
        );
        assert.match(
          nightly,
          new RegExp(`uses: \\./\\.github/workflows/${name.replace(".", "\\.")}$`, "m"),
        );
      }
    });

    /** @scenario "The nightly grants the permissions its called jobs request" */
    void it("grants the permissions requested by the gateway matrix", () => {
      const gatewayCall = /^  gateway-matrix:\n((?: {4}.*\n|\n)*)/m.exec(nightly)?.[1] ?? "";
      assert.match(gatewayCall, /^ {6}contents: read$/m);
      assert.match(gatewayCall, /^ {6}pull-requests: read$/m);
      assert.match(gatewayCall, /^ {6}id-token: write$/m);
    });
  });

  void describe("when the concurrency settings are read", () => {
    /** @scenario "A nightly run never cancels another run" */
    void it("has no cancelling group, and a called one cancels only for a pull request", () => {
      assert.doesNotMatch(nightly, /^concurrency:/m);
      assert.doesNotMatch(nightly, /cancel-in-progress: true/);
      for (const name of Object.keys(ABSORBED)) {
        const setting = /^ {2}cancel-in-progress: (.+)$/m.exec(read(name))?.[1] ?? "false";
        const onlyForPullRequests =
          setting === "false" || setting.includes("github.event_name == 'pull_request'");
        assert.ok(onlyForPullRequests, `${name} cancels with ${setting}`);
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
