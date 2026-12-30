/**
 * @vitest-environment node
 * PII detection from before it had a price, switched off and on again without a payer.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import {
  PII_CHECKS_PAYER_SINCE,
  type PiiCheckTerms,
  type PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import type { Monitor } from "@langwatch/monitor-contract";
import { Temporal, toDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { monitorRow } from "../../services/__tests__/monitor-move.fixture.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
} from "./monitor.fixture.ts";

const PROJECT_ID = "project-1";
const PII_TYPE = "presidio/pii_detection";
const JUDGE_TYPE = "langevals/llm_boolean";
const TARGET = { id: "monitor-1", projectId: PROJECT_ID };
const START = Temporal.Instant.from(PII_CHECKS_PAYER_SINCE);
const BEFORE = toDate(START.subtract({ hours: 1 }));
const NO_PLAN: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
const PLAN_REQUIRED = { code: "pii_model_plan_required" };

/** One stored evaluation that is off, older than the price unless the case says otherwise. */
async function storedOff({
  row = {},
  detectedPii = true,
  access = NO_PLAN,
  terms = { kind: "charged", by: "checks_price", since: 0 },
}: {
  row?: Partial<Monitor>;
  detectedPii?: boolean;
  access?: PiiEvaluationAccess;
  terms?: PiiCheckTerms["terms"];
} = {}) {
  const evaluators = new FakeMonitorEvaluators(["pii", "judge"], {
    pii: { evaluatorType: PII_TYPE, settings: {} },
    judge: { evaluatorType: JUDGE_TYPE, settings: { prompt: "Polite?" } },
  });
  if (detectedPii) evaluators.detectedPii.add("pii");
  const stored = monitorRow({
    ...TARGET,
    checkType: PII_TYPE,
    evaluatorId: "pii",
    enabled: false,
    createdAt: BEFORE,
    ...row,
  });
  const { evaluatorId } = stored;
  const evaluator = evaluatorId
    ? await evaluators.getById({ id: evaluatorId, projectId: PROJECT_ID })
    : null;
  const app = createMonitorTestApp({
    evaluators,
    repositories: createMonitorTestRepositories(
      MemoryMonitorRepository.create({ seed: [{ ...stored, evaluator }] }),
    ),
    piiAccess: () => access,
    piiTerms: () => terms,
  });
  const isOn = async () => (await app.getById(TARGET)).enabled;
  return { app, isOn };
}

const SAVE = {
  ...TARGET,
  name: "Personal data",
  checkType: PII_TYPE,
  evaluatorId: "pii",
  preconditions: [],
  parameters: {},
  mappings: {},
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
  enabled: true,
};

describe("given PII detection from before its price that is off", () => {
  describe.each<{ payer: string; access: PiiEvaluationAccess; terms?: PiiCheckTerms["terms"] }>([
    { payer: "without the plan", access: NO_PLAN },
    {
      payer: "whose traces LangWatch pays for",
      access: { kind: "not_paid", reason: "plan_required" },
    },
    {
      payer: "where no admin accepted the price",
      access: { kind: "not_paid", reason: "price_not_accepted" },
      terms: { kind: "not_accepted" },
    },
  ])("when an organization $payer switches it on", (organization) => {
    /** @scenario "PII detection older than its price is switched on again without a payer" */
    it("goes on, by its switch, a change and a save", async () => {
      const toggled = await storedOff(organization);
      await toggled.app.toggle({ ...TARGET, enabled: true });
      const patched = await storedOff(organization);
      await patched.app.patch({ ...TARGET, changes: { enabled: true } });
      const saved = await storedOff(organization);
      await saved.app.update(SAVE);

      expect(await toggled.isOn()).toBe(true);
      expect(await patched.isOn()).toBe(true);
      expect(await saved.isOn()).toBe(true);
    });

    /** @scenario "PII detection older than its price is switched on again without a payer" */
    it("goes on as a guardrail without an evaluator, by its own age", async () => {
      const { app, isOn } = await storedOff({
        ...organization,
        row: { evaluatorId: null, executionMode: "AS_GUARDRAIL" },
        detectedPii: false,
      });

      await app.toggle({ ...TARGET, enabled: true });

      expect(await isOn()).toBe(true);
    });
  });

  /** @scenario "PII detection older than its price is switched on again without a payer" */
  it("goes on when its experiment publishes it again", async () => {
    const row = { evaluatorId: null, experimentId: "experiment-1" };
    const { app, isOn } = await storedOff({ row });

    await app.upsertForExperiment({
      projectId: PROJECT_ID,
      experimentId: "experiment-1",
      name: "Personal data",
      checkType: PII_TYPE,
      slug: "personal-data",
      preconditions: [],
      parameters: {},
      mappings: {},
      sample: 1,
      enabled: true,
      executionMode: "ON_MESSAGE",
    });

    expect(await isOn()).toBe(true);
  });
});

describe("given an evaluation that is off and that the simple check does not answer", () => {
  /** @scenario "PII detection that is newer than its price is not switched on without a payer" */
  it.each([
    { what: "made once the price began", row: { createdAt: toDate(START) } },
    { what: "that runs a newer PII evaluator", detectedPii: false },
  ])("refuses one $what", async ({ what: _what, ...stored }) => {
    const { app, isOn } = await storedOff(stored);

    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn()).toBe(false);
  });

  /** @scenario "PII detection that is newer than its price is not switched on without a payer" */
  it("refuses to turn an older LLM judge into PII detection", async () => {
    const { app, isOn } = await storedOff({ row: { checkType: JUDGE_TYPE, evaluatorId: "judge" } });

    await expect(app.update(SAVE)).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn()).toBe(false);
  });

  /** @scenario "PII detection that the model would answer is not switched on before its price" */
  it("refuses an older one while the model answers and no admin accepted the price", async () => {
    const { app, isOn } = await storedOff({
      access: { kind: "available" },
      terms: { kind: "not_accepted" },
    });

    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject({
      code: "pii_checks_price_admin_only",
    });
    expect(await isOn()).toBe(false);
  });

  /** @scenario "PII detection that the model would answer is not switched on before its price" */
  it("refuses an older one on a self-hosted server without the licence", async () => {
    const { app, isOn } = await storedOff({ access: { kind: "plan_required", selfHosted: true } });

    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn()).toBe(false);
  });
});
