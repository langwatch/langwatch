// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Redelivery of evaluation's settled fact to digest's drain lane: the same fact handled twice
 * folds once into the project's week.
 * @see enterprise/modules/digest/specs/digest.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installDigest, type InstalledDigest, PROJECT, SENT_WEEK } from "./digest.fixture.ts";

const IN_SENT_WEEK = Date.parse("2026-11-11T12:00:00Z");

let digest: InstalledDigest;

beforeEach(() => {
  digest = installDigest();
});

afterEach(async () => {
  await digest.close();
});

describe("when the same settled evaluation reaches digest's drain lane twice", () => {
  const settled = (evaluationId: string) => ({
    tenantId: PROJECT,
    projectId: PROJECT,
    occurredAt: IN_SENT_WEEK,
    evaluationId,
    evaluatorType: "langevals/exact_match",
    passed: true,
  });

  /** @scenario "A redelivered event is not counted twice" */
  it("counts it once in the project's week", async () => {
    await digest.evaluationCompleted(settled("evaluation-1"));
    await digest.evaluationCompleted(settled("evaluation-1"));
    await digest.evaluationCompleted(settled("evaluation-2"));

    await vi.waitFor(async () => {
      const week = await digest.projectWeek({ isoWeek: SENT_WEEK });
      expect(week?.evaluators["langevals/exact_match"]?.runs).toBe(2);
    });
    expect((await digest.projectWeek({ isoWeek: SENT_WEEK }))?.evaluators).toEqual({
      "langevals/exact_match": { runs: 2, passed: 2, failed: 0 },
    });
  });
});
