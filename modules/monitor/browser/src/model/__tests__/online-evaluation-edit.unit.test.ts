import { DEFAULT_JUDGE, type JudgeDraft } from "@langwatch/monitor-contract/draft";
/**
 * When saving an evaluation asks for the price of PII detection.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { describe, expect, it } from "vitest";

import {
  asksPiiPriceOnSave,
  latestPastLabelOf,
  versionRunsPiiOf,
  type EditOrigin,
  type SavedMonitor,
} from "../online-evaluation-edit.ts";

const PII: JudgeDraft = { ...DEFAULT_JUDGE, engine: "pii" };
const PICKED: JudgeDraft = {
  ...DEFAULT_JUDGE,
  engine: "specialised",
  saved: {
    id: "evaluator_1",
    name: "Personal data",
    type: "evaluator",
    config: { evaluatorType: "presidio/pii_detection", settings: {} },
  },
};
const LLM: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge" };

function originOf({
  judge,
  ...state
}: Pick<SavedMonitor, "enabled" | "autoPausedAt"> & { judge: JudgeDraft }): EditOrigin {
  const monitor: SavedMonitor = {
    id: "monitor_1",
    name: "Personal data",
    checkType: "presidio/pii_detection",
    query: "SELECT TraceId FROM traces",
    endRule: null,
    schedule: null,
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: { id: "evaluator_1", name: "Personal data", type: "evaluator", config: {} },
    preconditions: [],
    preconditionsAfterQuery: true,
    threadIdleTimeout: null,
    matchPlan: null,
    mappings: null,
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    parameters: {},
    updatedAt: "2026-12-18T00:00:00.000Z",
    ...state,
  };
  return {
    monitor,
    evaluatorId: "evaluator_1",
    judge,
    base: { type: "evaluator", config: {} },
    preconditions: [],
    isJudgeReadOnly: false,
    hasOwnInputs: false,
    notes: [],
  };
}

const PAUSED = "2026-12-26T10:00:00.000Z";

describe("asksPiiPriceOnSave", () => {
  /** @scenario "Saving an edit asks for the price only when it switches PII detection on" */
  it.each([
    { save: "a new one", origin: undefined, asks: true },
    { save: "one on with another judge", origin: { judge: LLM, enabled: true }, asks: true },
    {
      save: "one that paused itself",
      origin: { judge: PII, enabled: false, autoPausedAt: PAUSED },
      asks: true,
    },
    { save: "one already on", origin: { judge: PII, enabled: true }, asks: false },
    { save: "one that is off", origin: { judge: PII, enabled: false }, asks: false },
    { save: "one off with another judge", origin: { judge: LLM, enabled: false }, asks: false },
  ])("answers $asks for $save", ({ origin, asks }) => {
    expect(asksPiiPriceOnSave({ judge: PII, origin: origin && originOf(origin) })).toBe(asks);
  });

  /** @scenario "Picking an evaluator that detects personal data asks for the price too" */
  it.each([
    { save: "a new one", origin: undefined, asks: true },
    { save: "one on with another judge", origin: { judge: LLM, enabled: true }, asks: true },
    { save: "one already on with it", origin: { judge: PICKED, enabled: true }, asks: false },
  ])("answers $asks for $save, with a picked evaluator", ({ origin, asks }) => {
    expect(asksPiiPriceOnSave({ judge: PICKED, origin: origin && originOf(origin) })).toBe(asks);
  });

  /** @scenario "Saving an edit asks for the price only when it switches PII detection on" */
  it("asks nothing for a judge that is not PII detection", () => {
    expect(asksPiiPriceOnSave({ judge: LLM, origin: undefined })).toBe(false);
  });

  /** @scenario "The price is asked by the version the deploy label points at" */
  it.each([
    { save: "a label at PII, latest an LLM judge", judge: LLM, versionRunsPii: true, asks: true },
    { save: "no label now, latest PII", judge: LLM, versionRunsPii: true, asks: true },
    { save: "a label at an LLM judge, latest PII", judge: PII, versionRunsPii: false, asks: false },
    {
      save: "a version not read yet, judge PII",
      judge: PII,
      versionRunsPii: undefined,
      asks: true,
    },
    {
      save: "PII written as a new version",
      judge: PII,
      versionRunsPii: false,
      writesVersion: true,
      asks: true,
    },
  ])("answers $asks for $save", ({ asks, save: _save, ...read }) => {
    const origin = originOf({ judge: LLM, enabled: true });
    expect(asksPiiPriceOnSave({ ...read, origin })).toBe(asks);
  });

  /** @scenario "The price is asked by the version the deploy label points at" */
  it.each([
    { was: "at an LLM judge", savedVersionRunsPii: false, asks: true },
    { was: "at PII detection", savedVersionRunsPii: true, asks: false },
  ])("answers $asks for a dropped label that was $was", ({ savedVersionRunsPii, asks }) => {
    const origin = originOf({ judge: PII, enabled: true });
    expect(asksPiiPriceOnSave({ judge: PII, origin, savedVersionRunsPii })).toBe(asks);
  });
});

describe("versionRunsPiiOf", () => {
  const versionOf = ({ version, evaluatorType }: { version: number; evaluatorType: string }) => ({
    id: `version_${version}`,
    type: "evaluator",
    config: { evaluatorType },
    version,
  });
  const versions = [
    versionOf({ version: 2, evaluatorType: "langevals/llm_boolean" }),
    versionOf({ version: 1, evaluatorType: "presidio/pii_detection" }),
  ];
  const labels = [
    { label: "production", version: 1 },
    { label: "staging", version: 2 },
  ];

  /** @scenario "The price is asked by the version the deploy label points at" */
  it.each([
    { label: "production", runsPii: true },
    { label: "staging", runsPii: false },
    { label: "canary", runsPii: false },
    { label: undefined, runsPii: false },
  ])("answers $runsPii for the label $label", ({ label, runsPii }) => {
    expect(versionRunsPiiOf({ label, replacesLatest: false, versions, labels })).toBe(runsPii);
  });

  /** @scenario "The price is asked by the version the deploy label points at" */
  it("reads the newest version without a label, unless the save replaces it or none is read", () => {
    const oldestFirst = [
      versionOf({ version: 1, evaluatorType: "langevals/llm_boolean" }),
      versionOf({ version: 2, evaluatorType: "presidio/pii_detection" }),
    ];
    const read = { label: undefined, labels, versions: oldestFirst };

    expect(versionRunsPiiOf({ ...read, replacesLatest: false })).toBe(true);
    expect(versionRunsPiiOf({ ...read, replacesLatest: true })).toBeUndefined();
    expect(versionRunsPiiOf({ ...read, versions: [], replacesLatest: false })).toBeUndefined();
  });
});

describe("latestPastLabelOf", () => {
  const versions = [{ version: 1 }, { version: 3 }, { version: 2 }];
  const labels = [{ label: "production", version: 1 }];

  /** @scenario "A save on a label writes the examples the editor shows" */
  it("answers the latest version while the editor opened an older one", () => {
    const at = { label: "production", versions, labels };
    expect(latestPastLabelOf({ ...at, opened: 1 })).toEqual({ version: 3 });
    expect(latestPastLabelOf({ ...at, opened: undefined })).toEqual({ version: 3 });
    expect(latestPastLabelOf({ ...at, opened: 3 })).toBeUndefined();
  });

  it("answers none without a label or without versions", () => {
    expect(latestPastLabelOf({ label: undefined, opened: 1, versions, labels })).toBeUndefined();
    expect(
      latestPastLabelOf({ label: "production", opened: 1, versions: [], labels }),
    ).toBeUndefined();
  });
});
