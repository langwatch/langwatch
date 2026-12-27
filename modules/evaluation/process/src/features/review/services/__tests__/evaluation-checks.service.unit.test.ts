/** @see modules/evaluation/specs/online-evaluation-daily-checks.feature */
import { describe, expect, it } from "vitest";

import {
  DAY_MS,
  judgeMonitor,
  KEY,
  NOW,
  setUpChecks,
  SMALL,
  STRONG,
  VERSION,
} from "./evaluation-daily-check.fixtures.ts";

const ANN = { id: "user-ann" };

describe("the checks a member reads", () => {
  /** @scenario "The agreement covers the last seven days of the running version" */
  it("counts the last seven days of the running version", async () => {
    const { review, checks } = setUpChecks();
    const kept = [
      { evaluatorVersion: VERSION, age: 1, agreement: "agrees" as const },
      { evaluatorVersion: VERSION, age: 6, agreement: "differs" as const },
      { evaluatorVersion: VERSION, age: 2, agreement: "not_compared" as const },
      { evaluatorVersion: VERSION, age: 9, agreement: "agrees" as const },
      { evaluatorVersion: VERSION - 1, age: 1, agreement: "agrees" as const },
    ];
    for (const [index, { age, ...answer }] of kept.entries()) {
      await checks.saveAuditResult({
        ...KEY,
        ...answer,
        evaluationId: `evaluation-${index}`,
        traceId: `trace-${index}`,
        model: STRONG,
        day: "2026-12-20",
        passed: true,
        label: null,
        error: null,
        costUsd: null,
        createdAtMs: NOW - age * DAY_MS,
      });
    }

    const { rejudge } = await review.getChecks(KEY, ANN);

    expect(rejudge).toMatchObject({ compared: 2, agreed: 1 });
  });

  /** @scenario "The agreement covers the last seven days of the running version" */
  it("leaves out an earlier evaluator that had the same version number", async () => {
    const { review, checks } = setUpChecks({
      monitor: judgeMonitor({ evaluatorSince: new Date(NOW - 2 * DAY_MS) }),
    });
    for (const age of [3, 1]) {
      await checks.saveAuditResult({
        ...KEY,
        evaluatorVersion: VERSION,
        agreement: "agrees",
        evaluationId: `evaluation-${age}`,
        traceId: `trace-${age}`,
        model: STRONG,
        day: "2026-12-24",
        passed: true,
        label: null,
        error: null,
        costUsd: null,
        createdAtMs: NOW - age * DAY_MS,
      });
    }

    expect((await review.getChecks(KEY, ANN)).rejudge).toMatchObject({ compared: 1, agreed: 1 });
  });

  /** @scenario "The cost of judging again shows before it is switched on" */
  it("gives about what a day costs to a member who may see costs", async () => {
    const { state, review } = setUpChecks({
      buckets: [{ runs: 12, errors: 1, skipped: 1, judgeInputTokens: 10_000 }],
    });

    const { rejudge } = await review.getChecks(KEY, ANN);
    // 20 calls of 1,000 tokens in at 5 USD a million, and 150 out at 20 USD a million.
    expect(rejudge).toMatchObject({ isOn: false, model: STRONG, resultsPerDay: 20 });
    expect(rejudge?.costPerDayUsd).toBeCloseTo(20 * (0.005 + 0.003), 6);

    state.canSeeCosts = false;
    expect((await review.getChecks(KEY, ANN)).rejudge?.costPerDayUsd).toBeNull();
  });

  /** @scenario "Judging again cannot be switched on without a stronger model" */
  it("stays off without a stronger model, and can always be switched off", async () => {
    const { state, review } = setUpChecks();
    expect((await review.setRejudge({ ...KEY, isOn: true }, ANN)).rejudge?.isOn).toBe(true);

    state.judgeDefault = SMALL;
    expect((await review.setRejudge({ ...KEY, isOn: false }, ANN)).rejudge?.isOn).toBe(false);
    expect((await review.setRejudge({ ...KEY, isOn: true }, ANN)).rejudge).toMatchObject({
      isOn: false,
      model: null,
    });

    state.judgeDefault = STRONG;
    state.canSeeCosts = false;
    expect((await review.setRejudge({ ...KEY, isOn: true }, ANN)).rejudge?.isOn).toBe(false);
  });

  /** @scenario "Judging again can be switched off whatever else cannot be read" */
  it("answers a switch off while the project's models cannot be read", async () => {
    const { state, review, checks, switchOn } = setUpChecks();
    await switchOn();
    state.planFails = true;

    expect(await review.setRejudge({ ...KEY, isOn: false }, ANN)).toMatchObject({ rejudge: null });
    expect(await checks.isRejudgeOn(KEY)).toBe(false);
  });

  /** @scenario "Judging again can be switched off whatever else cannot be read" */
  it("still shows it on an evaluation that was switched off, until it is stopped", async () => {
    const { review, switchOn } = setUpChecks({ monitor: judgeMonitor({ enabled: false }) });
    await switchOn();

    expect((await review.getChecks(KEY, ANN)).rejudge).toMatchObject({
      isOn: true,
      isOffered: false,
      model: null,
    });
    expect((await review.setRejudge({ ...KEY, isOn: false }, ANN)).rejudge).toBeNull();
  });

  it("says an evaluation that is off is not checked", async () => {
    const { review } = setUpChecks({ monitor: judgeMonitor({ enabled: false }) });

    expect(await review.getChecks(KEY, ANN)).toMatchObject({ isChecked: false, thumbs: null });
  });

  it("refuses where the editor is off", async () => {
    const { state, review } = setUpChecks();
    state.flag = false;

    await expect(review.getChecks(KEY, ANN)).rejects.toMatchObject({
      code: "online_evaluations_editor_not_enabled",
    });
  });
});
