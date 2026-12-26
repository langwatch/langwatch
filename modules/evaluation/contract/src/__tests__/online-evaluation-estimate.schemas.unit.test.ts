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

  const scoreOver = (min: number, max: number) => ({
    extraQuestions: [{ kind: "score", instructions: "How polite?", range: { min, max } }],
  });
  const boolean = { kind: "boolean", instructions: "Is it polite?" };
  const namesOf = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ name: `answer_${at}` }));

  /** @scenario "No estimate writes out more levels than a judge asks" */
  /** @scenario "No request asks a score question on more than ten levels" */
  it("takes an extra score question on 2 to 10 whole levels and refuses any other", () => {
    expect(engineOf(scoreOver(0, 1)).success).toBe(true);
    expect(engineOf(scoreOver(1, 10)).success).toBe(true);
    for (const [min, max] of [
      [1, 11],
      [0, 10_000_000],
      [3, 3],
      [5, 1],
      [0.5, 4],
    ] as const) {
      expect(engineOf(scoreOver(min, max)).error?.issues[0]?.path.slice(0, 3)).toEqual([
        "extraQuestions",
        0,
        "range",
      ]);
    }
  });

  /** @scenario "A draft past what a save takes is refused" */
  it.each([
    {
      name: "a long question",
      over: { extraQuestions: [{ ...boolean, instructions: "q".repeat(2_001) }] },
    },
    {
      name: "too many answers",
      over: {
        extraQuestions: [{ kind: "category", instructions: "Which?", options: namesOf(21) }],
      },
    },
    { name: "too many reasons", over: { reasons: namesOf(13) } },
    { name: "a long reason", over: { reasons: [{ name: "r".repeat(65) }] } },
    {
      name: "two questions under one id",
      over: {
        extraQuestions: [
          { ...boolean, id: "tone" },
          { ...boolean, id: "tone" },
        ],
      },
    },
    { name: "a reserved id", over: { extraQuestions: [{ ...boolean, id: "judge" }] } },
    {
      name: "an id another question gets from its place",
      over: { extraQuestions: [boolean, { ...boolean, id: "question_1" }] },
    },
  ])("refuses $name", ({ over }) => {
    expect(engineOf(over).success).toBe(false);
  });

  /** @scenario "A category check is estimated up to the answers a judge runs" */
  it("takes as many categories as the judge asks and no more", () => {
    expect(engineOf({ resultType: "category", categories: namesOf(255) }).success).toBe(true);
    expect(engineOf({ resultType: "category", categories: namesOf(256) }).success).toBe(false);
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
