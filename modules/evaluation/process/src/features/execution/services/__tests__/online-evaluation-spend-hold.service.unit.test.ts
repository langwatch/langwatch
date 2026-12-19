/**
 * @vitest-environment node
 * Work done for an online evaluation holds a fixed amount of its daily cap. ADR-264, ADR-241.
 */
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationCostRepository } from "../../../../repositories/memory/memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailySpendRepository } from "../../../../repositories/memory/memory.evaluation-daily-spend.repository.ts";
import {
  DAILY_CAP_HOLD_TTL_MS,
  dailyCapDayOf,
  toNanoUsd,
} from "../../../../rules/evaluation-daily-cap.rules.ts";
import { EvaluationLifecycleService } from "../../../../services/evaluation-lifecycle.service.ts";
import { EvaluationDailyCapService } from "../evaluation-daily-cap.service.ts";
import { EvaluationEditorFlagService } from "../evaluation-editor-flag.service.ts";
import { OnlineEvaluationSpendHoldService } from "../online-evaluation-spend-hold.service.ts";

const PROJECT = "project-spend-hold";
const MONITOR = "monitor-spend-hold";

function harness({ capUsd }: { capUsd: number | null | "missing" }) {
  const spend = MemoryEvaluationDailySpendRepository.create();
  const monitor = buildMonitor({
    id: MONITOR,
    projectId: PROJECT,
    dailyCapUsd: capUsd === "missing" ? null : capUsd,
  });
  const monitors = createApiFixture<MonitorApi>({
    findById: async () => (capUsd === "missing" ? undefined : monitor),
  });
  const dailyCap = EvaluationDailyCapService.create({
    spend,
    costs: MemoryEvaluationCostRepository.create(),
    lifecycle: EvaluationLifecycleService.create(),
    editorFlag: EvaluationEditorFlagService.create({
      flags: { isEnabled: async () => true },
      projects: { findOrganizationId: async () => "organization-spend-hold" },
    }),
  });
  const holds = OnlineEvaluationSpendHoldService.create({ monitors, dailyCap });
  const key = { projectId: PROJECT, monitorId: MONITOR, day: dailyCapDayOf(nowEpochMs()).day };

  return {
    spend,
    key,
    hold: (spendId: string) =>
      holds.hold({ projectId: PROJECT, monitorId: MONITOR, usd: 0.5, spendId }),
    spent: (usd: number, calls: number) =>
      spend.seed({ ...key, spentNanoUsd: toNanoUsd(usd), calls }),
    todayUsd: () => {
      const state = spend.readDay(key);
      return state.kind === "unseeded" ? null : state.spent / 1e9;
    },
  };
}

describe("OnlineEvaluationSpendHoldService", () => {
  it("holds without counting when the evaluation has no daily cap", async () => {
    const h = harness({ capUsd: null });

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: true });
    expect(h.todayUsd()).toBeNull();
  });

  it("holds and counts the charge when the cap has room", async () => {
    const h = harness({ capUsd: 1 });
    await h.spent(0.2, 4);

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: true });
    expect(h.todayUsd()).toBeCloseTo(0.7);
  });

  it("seeds a missing day counter before it counts the charge", async () => {
    const h = harness({ capUsd: 1 });

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: true });
    expect(h.todayUsd()).toBeCloseTo(0.5);
  });

  it("refuses and counts nothing when the cap has no room", async () => {
    const h = harness({ capUsd: 1 });
    await h.spent(0.6, 3);

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: false });
    expect(h.todayUsd()).toBeCloseTo(0.6);
  });

  it("counts the same spend id once and answers the same both times", async () => {
    const h = harness({ capUsd: 1 });
    await h.spent(0, 0);

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: true });
    await expect(h.hold("investigation-1")).resolves.toEqual({ held: true });
    expect(h.todayUsd()).toBeCloseTo(0.5);
  });

  it("leaves the charge out of the mean a judge call holds", async () => {
    const h = harness({ capUsd: 10 });
    await h.spent(0.2, 2);
    await h.hold("investigation-1");

    const judge = await h.spend.hold({
      ...h.key,
      holdId: "evaluation-1",
      spendId: "evaluation-1",
      capNanoUsd: toNanoUsd(10),
      now: nowEpochMs(),
      holdTtlMs: DAILY_CAP_HOLD_TTL_MS,
    });
    expect(judge).toMatchObject({ kind: "held", heldNanoUsd: toNanoUsd(0.1) });
  });

  it("holds nothing for a monitor the project no longer has", async () => {
    const h = harness({ capUsd: "missing" });

    await expect(h.hold("investigation-1")).resolves.toEqual({ held: false });
  });
});
