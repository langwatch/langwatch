/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { onlineEvaluationEstimateSchema } from "../evaluation-trpc.schemas.ts";

const ESTIMATE = {
  valid: true,
  window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
  traces: { perDay: 700, isAtLeast: false },
  matched: { perDay: 200, isAtLeast: false },
  calls: { perDay: 100, isAtLeast: false },
  costPerCallUsd: 0.001,
  costPerDayUsd: 0.1,
  pricing: { basis: "model_rate", tokensPerCall: 900, sizedFrom: "sample" },
  countedAt: "2026-12-13T00:00:00Z",
  isCached: false,
};

describe("the online evaluation estimate schema", () => {
  /** @scenario An estimate from a server that does not name what it counted still reads */
  it("reads an estimate with and without the unit counted", () => {
    const conversations = { ...ESTIMATE, matchedUnit: "conversation" };

    expect(onlineEvaluationEstimateSchema.parse(ESTIMATE)).toEqual(ESTIMATE);
    expect(onlineEvaluationEstimateSchema.parse(conversations)).toEqual(conversations);
  });

  /** @scenario An estimate from a server that does not name what it counted still reads */
  it("does not list the unit as required in the published schema", () => {
    const published = JSON.stringify(z.toJSONSchema(onlineEvaluationEstimateSchema));

    expect(published).toContain('"matchedUnit"');
    expect(published).not.toMatch(/"required":\[[^\]]*"matchedUnit"/);
  });
});
