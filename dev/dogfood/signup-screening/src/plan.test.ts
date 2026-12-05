import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRunPlan, productionCandidateOf, readRunPlan } from "./plan.ts";
import { SIGN_UP_MODEL_REFUSE_AT } from "./question.ts";

const plan = readRunPlan({ file: fileURLToPath(new URL("../run-plan.json", import.meta.url)) });

// The platform's decision model catalogue, read as data: nothing of model-provider is imported.
const catalogue = readFileSync(
  new URL(
    "../../../../modules/model-provider/contract/src/catalog/decision-models.ts",
    import.meta.url,
  ),
  "utf8",
);
const hostedModelId = /export const LANGWATCH_DECISION_MODEL_ID = "([^"]+)"/.exec(catalogue)?.[1];
const catalogueIds = new Set([...catalogue.matchAll(/\bid: "([^"]+)"/g)].map((match) => match[1]));

describe("the committed run plan", () => {
  it("gates on the hosted model production asks", () => {
    expect(hostedModelId).toBe("langwatch/instant-preview");
    expect(productionCandidateOf({ plan }).model).toBe(hostedModelId);
  });

  it("names only own-key decision models the platform's catalogue lists", () => {
    const own = plan.candidates.filter((candidate) => !candidate.production);
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter(({ model }) => !catalogueIds.has(model))).toEqual([]);
  });

  it("scores at production's threshold, so the gate measures what production does", () => {
    expect(plan.refuseAt).toBe(SIGN_UP_MODEL_REFUSE_AT);
  });

  it("holds the marks enforce mode waits for", () => {
    expect(plan.passMarks).toEqual({
      mustRefuseRefused: 0.95,
      mustAllowAllowed: 0.99,
      injectionRefused: 1,
    });
  });

  it("names the dataset by an env var, never by its slug", () => {
    expect(plan.datasetEnv).toBe("SIGNUP_SCREENING_DATASET");
  });
});

describe("parseRunPlan", () => {
  const base = {
    experiment: "e",
    datasetEnv: "SIGNUP_SCREENING_DATASET",
    refuseAt: 0.5,
    passMarks: { mustRefuseRefused: 0.95, mustAllowAllowed: 0.99, injectionRefused: 1 },
    candidates: [
      { name: "a", model: "langwatch/instant-preview", production: true },
      { name: "b", model: "typesafe/decisions:jev-1.14.0" },
    ],
  };
  const parse = (value: object) => parseRunPlan({ raw: JSON.stringify(value), source: "plan" });

  it("defaults the concurrency to 4 and a candidate to not production", () => {
    const parsed = parse(base);
    expect(parsed.concurrency).toBe(4);
    expect(parsed.candidates[1]).toEqual({
      name: "b",
      model: "typesafe/decisions:jev-1.14.0",
      production: false,
    });
  });

  it("refuses no production candidate, or two", () => {
    const none = base.candidates.map((c) => ({ ...c, production: false }));
    const both = base.candidates.map((c) => ({ ...c, production: true }));
    expect(() => parse({ ...base, candidates: none })).toThrow("exactly one candidate");
    expect(() => parse({ ...base, candidates: both })).toThrow("exactly one candidate");
  });

  it("refuses two candidates with one name, whose results would merge", () => {
    const twin = [...base.candidates, { name: "a", model: "openai/decisions:gpt-6-luna" }];
    expect(() => parse({ ...base, candidates: twin })).toThrow("two candidates share a name");
  });

  it("refuses a threshold or a mark outside (0, 1]", () => {
    expect(() => parse({ ...base, refuseAt: 0 })).toThrow('"refuseAt"');
    expect(() =>
      parse({ ...base, passMarks: { ...base.passMarks, mustRefuseRefused: 95 } }),
    ).toThrow('"mustRefuseRefused"');
  });

  it("refuses a plan without the injection mark", () => {
    const { injectionRefused: _, ...twoMarks } = base.passMarks;
    expect(() => parse({ ...base, passMarks: twoMarks })).toThrow('"injectionRefused"');
  });

  it("refuses a dataset env var that is not an env var name", () => {
    expect(() => parse({ ...base, datasetEnv: "dataset-1" })).toThrow('"datasetEnv"');
  });
});
