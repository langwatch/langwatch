import { describe, expect, it } from "vitest";

import {
  datasetSlugOf,
  parseFlags,
  promptSelectorOf,
  readConfig,
  requireDatasetSlug,
  runPlanFileOf,
} from "./config.ts";

const plan = { datasetEnv: "SIGNUP_SCREENING_DATASET" };

describe("readConfig", () => {
  it("names every missing setting, and never a value", () => {
    expect(() => readConfig({ env: { LANGWATCH_API_KEY: "key-1" } })).toThrow(
      "LANGWATCH_ENDPOINT, LANGWATCH_PROJECT_ID must be set",
    );
  });

  it("drops a trailing slash from the endpoint", () => {
    expect(
      readConfig({
        env: {
          LANGWATCH_ENDPOINT: "https://lw.example.com/",
          LANGWATCH_API_KEY: "key-1",
          LANGWATCH_PROJECT_ID: "project-1",
        },
      }).endpoint,
    ).toBe("https://lw.example.com");
  });
});

describe("the dataset slug", () => {
  it("is read from the env var the plan names, trimmed", () => {
    const env = { SIGNUP_SCREENING_DATASET: " dataset-1 " };
    expect(datasetSlugOf({ env, plan })).toBe("dataset-1");
    expect(requireDatasetSlug({ env, plan })).toBe("dataset-1");
  });

  it("is null for a dry run when the env var is unset or blank", () => {
    expect(datasetSlugOf({ env: {}, plan })).toBeNull();
    expect(datasetSlugOf({ env: { SIGNUP_SCREENING_DATASET: " " }, plan })).toBeNull();
  });

  it("stops the eval when unset, naming the env var", () => {
    expect(() => requireDatasetSlug({ env: {}, plan })).toThrow(
      "SIGNUP_SCREENING_DATASET must be set",
    );
  });
});

describe("the prompt version", () => {
  it("is the version tagged production while SIGNUP_SCREENING_PROMPT_VERSION is blank", () => {
    expect(promptSelectorOf({ env: {} })).toEqual({ kind: "tag", tag: "production" });
    expect(promptSelectorOf({ env: { SIGNUP_SCREENING_PROMPT_VERSION: " " } })).toEqual({
      kind: "tag",
      tag: "production",
    });
  });

  it("is the version SIGNUP_SCREENING_PROMPT_VERSION names, for comparing one with another", () => {
    expect(promptSelectorOf({ env: { SIGNUP_SCREENING_PROMPT_VERSION: " 3 " } })).toEqual({
      kind: "version",
      version: 3,
    });
  });

  it("stops the eval on anything but a whole number of at least 1, naming the env var", () => {
    for (const value of ["0", "-1", "1.5", "v3", "3a", "1e3"]) {
      expect(() => promptSelectorOf({ env: { SIGNUP_SCREENING_PROMPT_VERSION: value } })).toThrow(
        "SIGNUP_SCREENING_PROMPT_VERSION must be a whole number of at least 1",
      );
    }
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
