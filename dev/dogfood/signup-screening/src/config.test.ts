import { describe, expect, it } from "vitest";

import { parseFlags, privateDatasetSlugOf, readConfig, runPlanFileOf } from "./config.ts";

const plan = {
  privateDatasetEnv: "SIGNUP_SCREENING_PRIVATE_DATASET",
  syntheticDataset: "signup-screening-synthetic",
};

describe("readConfig", () => {
  it("names every missing setting, and never a value", () => {
    expect(() => readConfig({ env: { LANGWATCH_API_KEY: "sk-secret-value" } })).toThrow(
      "LANGWATCH_ENDPOINT, LANGWATCH_PROJECT_ID must be set",
    );
  });

  it("drops a trailing slash from the endpoint", () => {
    expect(
      readConfig({
        env: {
          LANGWATCH_ENDPOINT: "https://lw.example.com/",
          LANGWATCH_API_KEY: "k",
          LANGWATCH_PROJECT_ID: "p",
        },
      }).endpoint,
    ).toBe("https://lw.example.com");
  });
});

describe("privateDatasetSlugOf", () => {
  it("is null when the env var the plan names is unset or blank", () => {
    expect(privateDatasetSlugOf({ env: {}, plan })).toBeNull();
    expect(
      privateDatasetSlugOf({ env: { SIGNUP_SCREENING_PRIVATE_DATASET: " " }, plan }),
    ).toBeNull();
  });

  it("refuses the synthetic dataset's slug, which the sync would overwrite", () => {
    expect(() =>
      privateDatasetSlugOf({
        env: { SIGNUP_SCREENING_PRIVATE_DATASET: "signup-screening-synthetic" },
        plan,
      }),
    ).toThrow("names the synthetic dataset");
  });
});

describe("parseFlags", () => {
  it("reads --dry-run and refuses anything else, so a typo never runs for real", () => {
    expect(parseFlags({ argv: ["--dry-run"] })).toEqual({ dryRun: true });
    expect(parseFlags({ argv: [] })).toEqual({ dryRun: false });
    expect(() => parseFlags({ argv: ["--dryrun"] })).toThrow("Unknown arguments: --dryrun");
  });
});

describe("runPlanFileOf", () => {
  it("takes the env's plan file over run-plan.json", () => {
    expect(runPlanFileOf({ env: {}, here: "/h" })).toBe("/h/run-plan.json");
    expect(runPlanFileOf({ env: { SIGNUP_SCREENING_RUN_PLAN: "/p.json" }, here: "/h" })).toBe(
      "/p.json",
    );
  });
});
