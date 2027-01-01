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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const AFTER = toDate(START.add({ hours: 1 }));
const NO_PLAN: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
const PLAN_REQUIRED = { code: "pii_model_plan_required" };
const UNREADABLE_AGE = { detectedPii: false, isAgeUnreadable: true };

/** `later` was made once the price began, the others before. */
class DatedEvaluators extends FakeMonitorEvaluators {
  /** Set where the age of an evaluator cannot be read. */
  isAgeUnreadable = false;

  override async detectedPiiBeforePayer(input: { evaluatorId: string }) {
    if (this.isAgeUnreadable) throw new Error("the store is down");
    return super.detectedPiiBeforePayer(input);
  }

  override async getById(input: { id: string; projectId: string }) {
    const createdAt = input.id === "later" ? AFTER : BEFORE;
    return { ...(await super.getById(input)), createdAt };
  }
}

// Writes happen once the price began, whatever day the test runs.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AFTER });
});
afterEach(() => {
  vi.useRealTimers();
});

/** One stored evaluation that is off, older than the price unless the case says otherwise. */
async function storedOff({
  row = {},
  detectedPii = true,
  isAgeUnreadable = false,
  access = NO_PLAN,
  terms = { kind: "charged", by: "checks_price", since: 0 },
}: {
  row?: Partial<Monitor>;
  detectedPii?: boolean;
  isAgeUnreadable?: boolean;
  access?: PiiEvaluationAccess;
  terms?: PiiCheckTerms["terms"];
} = {}) {
  const evaluators = new DatedEvaluators(["pii", "judge", "later"], {
    pii: { evaluatorType: PII_TYPE, settings: {} },
    judge: { evaluatorType: JUDGE_TYPE, settings: { prompt: "Polite?" } },
    later: { evaluatorType: PII_TYPE, settings: {} },
  });
  if (detectedPii) evaluators.detectedPii.add("pii");
  evaluators.isAgeUnreadable = isAgeUnreadable;
  const stored = monitorRow({
    ...TARGET,
    checkType: PII_TYPE,
    evaluatorId: "pii",
    enabled: false,
    createdAt: BEFORE,
    evaluatorSince: null,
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
  it("goes on when its evaluator's age cannot be read", async () => {
    const { app, isOn } = await storedOff({ detectedPii: false, isAgeUnreadable: true });

    await app.toggle({ ...TARGET, enabled: true });

    expect(await isOn()).toBe(true);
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

describe("given older PII detection with no saved evaluator that is off", () => {
  /** @scenario "Older PII detection that gets its evaluator by an edit stays older" */
  it("goes on after an edit gave it an evaluator", async () => {
    const { app, isOn } = await storedOff({ row: { evaluatorId: null } });
    await app.update({ ...SAVE, name: "Renamed", evaluatorId: "later", enabled: false });
    const { evaluatorId, evaluatorSince } = await app.getById(TARGET);
    expect({ evaluatorId, evaluatorSince }).toEqual({ evaluatorId: "later", evaluatorSince: null });

    // The memory store joins no evaluator to a saved row, so the row is seeded as saved.
    const edited = await storedOff({ row: { evaluatorId, evaluatorSince } });
    await edited.app.toggle({ ...TARGET, enabled: true });

    expect(await isOn()).toBe(false);
    expect(await edited.isOn()).toBe(true);
  });

  /** @scenario "Older PII detection that gets its evaluator by an edit stays older" */
  it("goes on by the edit that gives it one", async () => {
    const { app, isOn } = await storedOff({ row: { evaluatorId: null } });

    await app.update({ ...SAVE, evaluatorId: "later" });

    expect(await isOn()).toBe(true);
  });
});

describe("given PII detection that is moved to an evaluator from after the price", () => {
  const PRICE_OPEN = {
    access: { kind: "not_paid", reason: "price_not_accepted" },
    terms: { kind: "not_accepted" },
  } as const;
  const MADE_SINCE = { createdAt: toDate(START) };

  /** @scenario "Older PII detection moved to a newer PII evaluator stays older" */
  it.each([
    { what: "that is on", enabled: true, organization: {} },
    { what: "that is on, with a price not accepted", enabled: true, organization: PRICE_OPEN },
    { what: "that is off", enabled: false, organization: {} },
    { what: "with an age that cannot be read", enabled: true, organization: UNREADABLE_AGE },
  ])("keeps the age of an older one $what", async ({ enabled, organization }) => {
    const { app } = await storedOff({ ...organization, row: { enabled } });

    await app.update({ ...SAVE, enabled, evaluatorId: "later" });

    const moved = await app.getById(TARGET);
    expect(moved).toMatchObject({ enabled, evaluatorId: "later", keepsPiiAge: true });
  });

  /** @scenario "Older PII detection moved to a newer PII evaluator stays older" */
  it("keeps the age of an older guardrail moved by a change of its evaluator alone", async () => {
    const { app } = await storedOff({ row: { enabled: true, executionMode: "AS_GUARDRAIL" } });

    await app.patch({ ...TARGET, changes: { evaluatorId: "later" } });

    expect(await app.getById(TARGET)).toMatchObject({ evaluatorId: "later", keepsPiiAge: true });
  });

  /** @scenario "Older PII detection moved to a newer PII evaluator stays older" */
  it("is switched on again without a payer, and read as older", async () => {
    // The memory store joins no evaluator to a saved row, so the row is seeded as moved.
    const row = { evaluatorId: "later", evaluatorSince: AFTER, keepsPiiAge: true };
    const { app, isOn } = await storedOff({ row });

    await app.toggle({ ...TARGET, enabled: true });

    expect(await isOn()).toBe(true);
    expect((await app.getForReaders(TARGET)).ranPiiBeforePrice).toBe(true);
  });

  /** @scenario "PII detection moved before the price by a version without the mark stays older" */
  it("counts one moved before the price without the mark as older by its evaluator", async () => {
    const row = { evaluatorSince: BEFORE, keepsPiiAge: false };
    const { app, isOn } = await storedOff({ row });

    await app.toggle({ ...TARGET, enabled: true });

    expect(await isOn()).toBe(true);
    expect((await app.getForReaders(TARGET)).ranPiiBeforePrice).toBe(true);
  });

  /** @scenario "Moving PII detection made since the price does not make it older" */
  it("asks one made since the price for its plan or price when it ran an older one", async () => {
    const row = { ...MADE_SINCE, enabled: true };
    const free = await storedOff({ row });
    const unaccepted = await storedOff({ ...PRICE_OPEN, row });
    const moved = { ...SAVE, evaluatorId: "later" };

    await expect(free.app.update(moved)).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(unaccepted.app.update(moved)).rejects.toMatchObject({
      code: "pii_checks_price_admin_only",
    });
    expect((await free.app.getById(TARGET)).evaluatorId).toBe("pii");
  });

  /** @scenario "Moving PII detection made since the price does not make it older" */
  it("marks none made since the price, moved while it is off", async () => {
    const { app, isOn } = await storedOff({ row: MADE_SINCE });

    await app.update({ ...SAVE, enabled: false, evaluatorId: "later" });

    expect((await app.getById(TARGET)).keepsPiiAge).not.toBe(true);
    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn()).toBe(false);
  });

  /** @scenario "PII detection turned into another judge no longer keeps its age" */
  it("forgets the age once it becomes an LLM judge", async () => {
    const row = { evaluatorId: "later", evaluatorSince: AFTER, keepsPiiAge: true };
    const { app } = await storedOff({ row });

    await app.update({ ...SAVE, enabled: false, checkType: JUDGE_TYPE, evaluatorId: "judge" });

    expect((await app.getById(TARGET)).keepsPiiAge).toBe(false);
  });

  /** @scenario "PII detection turned into another judge no longer keeps its age" */
  it("forgets the age when its own evaluator is about to be saved as an LLM judge", async () => {
    const row = { evaluatorId: "later", evaluatorSince: AFTER, keepsPiiAge: true };
    const { app } = await storedOff({ row });

    await app.update({ ...SAVE, enabled: false, checkType: JUDGE_TYPE, evaluatorId: "later" });

    expect((await app.getById(TARGET)).keepsPiiAge).toBe(false);
  });

  /** @scenario "PII detection turned into another judge no longer keeps its age" */
  it("keeps the age on a save of the same PII evaluator", async () => {
    const row = { evaluatorId: "later", evaluatorSince: AFTER, keepsPiiAge: true };
    const { app } = await storedOff({ row });

    await app.update({ ...SAVE, enabled: false, evaluatorId: "later" });

    expect((await app.getById(TARGET)).keepsPiiAge).toBe(true);
  });
});

describe("given a reader who opens the list or a page", () => {
  type Read = { what: string; stored: Parameters<typeof storedOff>[0]; older: boolean | undefined };
  const reads: Read[] = [
    { what: "one from before the price", stored: {}, older: true },
    { what: "one without an evaluator", stored: { row: { evaluatorId: null } }, older: true },
    {
      what: "one made once the price began",
      stored: { row: { createdAt: toDate(START) } },
      older: false,
    },
    {
      what: "one made once the price began, on and with an older evaluator",
      stored: { row: { createdAt: toDate(START), enabled: true } },
      older: true,
    },
    {
      what: "one made once the price began, on and without an evaluator",
      stored: { row: { createdAt: toDate(START), enabled: true, evaluatorId: null } },
      older: false,
    },
    {
      what: "one whose older evaluator became PII detection later",
      stored: { detectedPii: false },
      older: false,
    },
    {
      what: "one without an evaluator that became PII detection later",
      stored: { row: { evaluatorId: null, evaluatorSince: AFTER } },
      older: false,
    },
    {
      what: "one whose evaluator's age cannot be read",
      stored: { detectedPii: false, isAgeUnreadable: true },
      older: true,
    },
    {
      what: "an LLM judge",
      stored: { row: { checkType: JUDGE_TYPE, evaluatorId: "judge" } },
      older: undefined,
    },
  ];

  /** @scenario "A page is told whether PII detection is older than its price" */
  it.each(reads)("says $older of $what", async ({ stored, older }) => {
    const { app } = await storedOff(stored);

    const [listed] = await app.listForReaders({ projectId: PROJECT_ID });
    const opened = await app.getForReaders(TARGET);

    expect(listed?.ranPiiBeforePrice).toBe(older);
    expect(opened.ranPiiBeforePrice).toBe(older);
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

  /** @scenario "An LLM judge that became PII detection while it was off is not older" */
  it.each([
    { what: "keeps no evaluator", evaluatorId: undefined },
    { what: "gets one", evaluatorId: "later" },
  ])("refuses an older judge turned into it while off that $what", async ({ evaluatorId }) => {
    const { app, isOn } = await storedOff({ row: { checkType: JUDGE_TYPE, evaluatorId: null } });
    await app.update({ ...SAVE, evaluatorId, enabled: false });

    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn()).toBe(false);
  });

  /** @scenario "An LLM judge that became PII detection while it was off is not older" */
  it("refuses an older judge its experiment published as PII detection while off", async () => {
    const { app, isOn } = await storedOff({
      row: { checkType: JUDGE_TYPE, evaluatorId: null, experimentId: "experiment-1" },
    });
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
      enabled: false,
      executionMode: "ON_MESSAGE",
    });

    await expect(app.toggle({ ...TARGET, enabled: true })).rejects.toMatchObject(PLAN_REQUIRED);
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
