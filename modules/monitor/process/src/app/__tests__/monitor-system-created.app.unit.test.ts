/**
 * @vitest-environment node
 *
 * A system-created evaluation keeps its billing exemption only while it runs what the system
 * set up.
 * @see modules/monitor/specs/monitor-service.feature
 */
import type { MonitorPatchInput, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { repurposesMonitor } from "../../rules/monitor-system-created.rules.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const NOW = new Date("2026-12-19T00:00:00.000Z");

const migrated: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: "project-1",
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_category",
  name: "Topics",
  slug: "topics-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [{ field: "trace.input", rule: "contains", value: "hello" }],
  parameters: {},
  mappings: { mapping: { input: "trace.input" }, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: 900,
  systemCreated: true,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

function harness() {
  const repository = MemoryMonitorRepository.create({ seed: [migrated] });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-2"]),
    recoverySwitch,
  });

  return { app, repository };
}

async function patched(changes: MonitorPatchInput["changes"]) {
  const { app, repository } = harness();
  await app.patch({ id: "monitor-1", projectId: "project-1", changes });
  const [stored] = await repository.findAllByIds({
    monitorIds: ["monitor-1"],
    projectId: "project-1",
  });

  return { stored, app, repository };
}

describe("a system-created evaluation", () => {
  describe("when a member repurposes it", () => {
    /** @scenario "A system-created evaluation a member repurposes is billed" */
    it.each<[string, MonitorPatchInput["changes"]]>([
      ["its check", { checkType: "langevals/llm_boolean" }],
      ["its evaluator", { evaluatorId: "evaluator-2" }],
      ["its filters", { preconditions: [] }],
    ])("drops the mark when %s changes", async (_what, changes) => {
      const { stored } = await patched(changes);

      expect(stored?.systemCreated).toBe(false);
    });
  });

  describe("when a member only renames it, pauses it or caps it", () => {
    /** @scenario "A system-created evaluation a member repurposes is billed" */
    it.each<[string, MonitorPatchInput["changes"]]>([
      ["a rename", { name: "Topics (renamed)" }],
      ["a pause", { enabled: false }],
      ["an enable", { enabled: true }],
      ["a daily cap", { dailyCapUsd: 5 }],
    ])("keeps the mark after %s", async (_what, changes) => {
      const { stored } = await patched(changes);

      expect(stored?.systemCreated).toBe(true);
    });

    /** @scenario "A system-created evaluation a member repurposes is billed" */
    it("keeps the mark after a toggle", async () => {
      const repository = MemoryMonitorRepository.create({ seed: [migrated] });
      const app = createMonitorTestApp({
        repositories: createMonitorTestRepositories(repository),
        evaluators: new FakeMonitorEvaluators(["evaluator-1"]),
      });

      await app.toggle({ id: "monitor-1", projectId: "project-1", enabled: false });
      await app.toggle({ id: "monitor-1", projectId: "project-1", enabled: true });

      const [stored] = await repository.findAllByIds({
        monitorIds: ["monitor-1"],
        projectId: "project-1",
      });
      expect(stored?.systemCreated).toBe(true);
    });
  });
});

describe("repurposesMonitor", () => {
  const schedule = { cron: "0 6 * * *", timezone: "UTC" };
  const existing = {
    checkType: "langevals/llm_category",
    evaluatorId: "evaluator-1",
    evaluatorLabel: "production",
    level: "trace",
    query: "trace.input contains 'a'",
    preconditions: { b: 1, a: 2 },
    schedule,
  } as const;
  const same = { ...existing };

  it.each<[string, Parameters<typeof repurposesMonitor>[0]["write"]]>([
    ["level", { ...same, level: "conversation" }],
    ["evaluator label", { ...same, evaluatorLabel: "staging" }],
    ["evaluator label removed", { ...same, evaluatorLabel: null }],
    ["query", { ...same, query: "trace.input contains 'b'" }],
    ["schedule cron", { ...same, schedule: { ...schedule, cron: "0 7 * * *" } }],
    ["schedule time zone", { ...same, schedule: { ...schedule, timezone: "Europe/Amsterdam" } }],
    ["schedule window", { ...same, schedule: { ...schedule, windowDays: 3 } }],
    ["schedule removed", { ...same, schedule: null }],
  ])("counts a new %s as a repurpose", (_what, write) => {
    expect(repurposesMonitor({ existing, write })).toBe(true);
  });

  /** @scenario "A system-created evaluation a member repurposes is billed" */
  it("does not count fields left out, or filters whose keys only moved", () => {
    expect(
      repurposesMonitor({
        existing,
        write: { checkType: existing.checkType, preconditions: { a: 2, b: 1 } },
      }),
    ).toBe(false);
  });
});
