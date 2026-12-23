/**
 * @vitest-environment node
 * @see modules/monitor/specs/monitor-service.feature
 */
import type { MonitorPatchInput, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
} from "./monitor.fixture.ts";

const CREATED = new Date("2026-12-19T00:00:00.000Z");
const MOVED = new Date("2026-12-20T00:00:00.000Z");

const monitor: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: "project-1",
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Polite",
  slug: "polite-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: { mapping: { input: "trace.input" }, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: CREATED,
  updatedAt: CREATED,
  evaluatorSince: MOVED,
  evaluator: null,
};

async function sinceAfter(changes: MonitorPatchInput["changes"]) {
  const repository = MemoryMonitorRepository.create({ seed: [monitor] });
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-2"]),
  });
  await app.patch({ id: "monitor-1", projectId: "project-1", changes });
  const stored = await repository.findById({ id: "monitor-1", projectId: "project-1" });
  return stored?.evaluatorSince?.getTime();
}

describe("an online evaluation that runs one evaluator", () => {
  /** @scenario "An evaluation moved to another evaluator says since when it runs it" */
  it("holds the time of a move to another evaluator", async () => {
    const before = Date.now();
    expect(await sinceAfter({ evaluatorId: "evaluator-2" })).toBeGreaterThanOrEqual(before);
  });

  /** @scenario "An evaluation moved to another evaluator says since when it runs it" */
  it.each<[string, MonitorPatchInput["changes"]]>([
    ["a rename", { name: "Kind" }],
    ["a save with the same evaluator", { evaluatorId: "evaluator-1" }],
  ])("keeps that time after %s", async (_what, changes) => {
    expect(await sinceAfter(changes)).toBe(MOVED.getTime());
  });
});
