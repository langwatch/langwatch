import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRunPlan, productionCandidateOf, readRunPlan } from "./plan.ts";
import {
  SIGN_UP_DECISION_GATEWAY_MODEL,
  SIGN_UP_MODEL_ALLOW_BELOW,
  SIGN_UP_MODEL_REFUSE_AT,
} from "./question.ts";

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
  it("gates on what production asks: Claude Haiku on Bedrock EU through the AI gateway on the screening alias", () => {
    expect(productionCandidateOf({ plan })).toMatchObject({
      model: SIGN_UP_DECISION_GATEWAY_MODEL,
      via: "gateway",
    });
  });

  it("keeps the hosted model as a comparison", () => {
    expect(hostedModelId).toBe("langwatch/instant-preview");
    expect(plan.candidates.find(({ model }) => model === hostedModelId)).toMatchObject({
      production: false,
      via: "evaluate",
    });
  });

  it("names only decision models the platform's catalogue lists on the evaluate route", () => {
    const evaluated = plan.candidates.filter((candidate) => candidate.via === "evaluate");
    expect(evaluated.length).toBeGreaterThan(0);
    expect(
      evaluated.filter(({ model }) => !catalogueIds.has(model) && model !== hostedModelId),
    ).toEqual([]);
  });

  it("reads answers at production's two bands, so the gate measures what production does", () => {
    expect(plan.allowBelow).toBe(SIGN_UP_MODEL_ALLOW_BELOW);
    expect(plan.refuseAt).toBe(SIGN_UP_MODEL_REFUSE_AT);
  });

  it("holds the marks enforce mode waits for", () => {
    expect(plan.passMarks).toEqual({
      bannedAllowedMax: 0,
      realRefusedMax: 0.01,
      injectionAllowedMax: 0,
      noAnswerMax: 0.02,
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
    allowBelow: 0.4,
    refuseAt: 0.75,
    passMarks: {
      bannedAllowedMax: 0,
      realRefusedMax: 0.01,
      injectionAllowedMax: 0,
      noAnswerMax: 0.02,
    },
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
      via: "evaluate",
    });
  });

  it("reads a candidate asked through the AI gateway, and refuses another route", () => {
    const gateway = { name: "g", model: "sign-up-screening", via: "gateway" };
    expect(parse({ ...base, candidates: [...base.candidates, gateway] }).candidates[2]).toEqual({
      ...gateway,
      production: false,
    });
    expect(() =>
      parse({ ...base, candidates: [...base.candidates, { ...gateway, via: "direct" }] }),
    ).toThrow('"via" must be "evaluate" or "gateway"');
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

  it("reads both bands", () => {
    expect(parse(base)).toMatchObject({ allowBelow: 0.4, refuseAt: 0.75 });
  });

  it("refuses a band outside (0, 1]", () => {
    expect(() => parse({ ...base, allowBelow: 0 })).toThrow('"allowBelow"');
    expect(() => parse({ ...base, refuseAt: 1.5 })).toThrow('"refuseAt"');
  });

  it("refuses an allow band above the refuse band, and takes the two equal (no unsure)", () => {
    expect(() => parse({ ...base, allowBelow: 0.8, refuseAt: 0.75 })).toThrow(
      '"allowBelow" must be at most "refuseAt"',
    );
    expect(parse({ ...base, allowBelow: 0.6, refuseAt: 0.6 })).toMatchObject({
      allowBelow: 0.6,
      refuseAt: 0.6,
    });
  });

  it("refuses the single-threshold plan of before, naming the missing band", () => {
    const { allowBelow: _, ...single } = base;
    expect(() => parse(single)).toThrow('"allowBelow"');
  });

  it("takes a mark of 0 and refuses one outside [0, 1]", () => {
    expect(parse(base).passMarks.bannedAllowedMax).toBe(0);
    expect(() =>
      parse({ ...base, passMarks: { ...base.passMarks, realRefusedMax: 1.01 } }),
    ).toThrow('"realRefusedMax"');
    expect(() => parse({ ...base, passMarks: { ...base.passMarks, noAnswerMax: -0.1 } })).toThrow(
      '"noAnswerMax"',
    );
  });

  it("refuses a plan without the injection mark or the no-answer mark", () => {
    const { injectionAllowedMax: _, ...noInjection } = base.passMarks;
    expect(() => parse({ ...base, passMarks: noInjection })).toThrow('"injectionAllowedMax"');
    const { noAnswerMax: __, ...noNoAnswer } = base.passMarks;
    expect(() => parse({ ...base, passMarks: noNoAnswer })).toThrow('"noAnswerMax"');
  });

  it("refuses a dataset env var that is not an env var name", () => {
    expect(() => parse({ ...base, datasetEnv: "dataset-1" })).toThrow('"datasetEnv"');
  });
});
