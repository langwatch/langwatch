/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  onlineEvaluationEstimateEngineSchema,
  onlineEvaluationEstimateSchema,
} from "../evaluation-trpc.schemas.ts";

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

describe("the engine a draft is priced as", () => {
  const engineOf = (over: object) =>
    onlineEvaluationEstimateEngineSchema.safeParse({ kind: "decision", ...over });

  /** @scenario "A draft's questions and question count have to agree" */
  it("refuses a count that differs from the questions named and takes either one alone", () => {
    const named = {
      extraQuestions: [{ kind: "boolean", instructions: "Did it apologise?" }],
      reasons: [{ name: "rude" }],
    };

    expect(engineOf({ ...named, questions: 3 }).success).toBe(true);
    expect(engineOf(named).success).toBe(true);
    expect(engineOf({ questions: 3 }).success).toBe(true);
    for (const questions of [1, 4]) {
      expect(engineOf({ ...named, questions }).error?.issues[0]?.path).toEqual(["questions"]);
    }
  });

  /** @scenario "A draft still being written is priced" */
  it("takes an answer with no name yet, and a question with one answer", () => {
    const half = { kind: "category", instructions: "Which one?", options: [{ name: "" }] };

    expect(engineOf({ categories: [{ name: "" }], extraQuestions: [half] }).success).toBe(true);
  });
});

describe("the online evaluation estimate schema", () => {
  /** @scenario "A client published before routed prices reads every estimate" */
  it("adds what is new in an optional field and no value to the closed basis", () => {
    const [estimated] = z.toJSONSchema(onlineEvaluationEstimateSchema).anyOf ??
      z.toJSONSchema(onlineEvaluationEstimateSchema).oneOf ?? [{}];
    const pricing = estimated?.properties?.pricing as z.core.JSONSchema.JSONSchema;

    expect(pricing.properties?.basis).toMatchObject({
      enum: ["model_rate", "decision_rate", "no_model_call", "unpriced"],
    });
    expect(pricing.required).not.toContain("detail");
  });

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
