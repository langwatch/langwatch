/**
 * @vitest-environment node
 * Every write that switches paid PII detection on asks for the plan.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { MonitorCreateInput } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
} from "./monitor.fixture.ts";

const PROJECT_ID = "project-1";
const PII_TYPE = "presidio/pii_detection";
const NOT_PAID: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
const PLAN_REQUIRED = { code: "pii_model_plan_required" };

function creation(overrides: Partial<MonitorCreateInput> = {}): MonitorCreateInput {
  return {
    projectId: PROJECT_ID,
    name: "Personal data",
    checkType: PII_TYPE,
    evaluatorId: "pii",
    preconditions: [],
    parameters: {},
    mappings: {},
    sample: 1,
    executionMode: "ON_MESSAGE",
    ...overrides,
  };
}

const judge = () => creation({ checkType: "langevals/llm_boolean", evaluatorId: "judge" });

/** An app whose plan the test changes, as an organization's does between two writes. */
function appWithPlan(access: PiiEvaluationAccess) {
  const plan = { access };
  const app = createMonitorTestApp({
    evaluators: new FakeMonitorEvaluators(["pii", "judge"], {
      pii: { evaluatorType: PII_TYPE, settings: {} },
      judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Polite?" } },
    }),
    piiAccess: () => plan.access,
  });
  const isOn = async (id: string) => (await app.getById({ id, projectId: PROJECT_ID })).enabled;
  return { app, plan, isOn };
}

/** Without the plan, and with each evaluator's production label at the other one's judge. */
async function appWithLabels() {
  const configs = {
    pii: { evaluatorType: PII_TYPE, settings: {} },
    judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Polite?" } },
  };
  const evaluators = new FakeMonitorEvaluators(["pii", "judge"], configs);
  evaluators.labelled.judge = { production: configs.pii };
  evaluators.labelled.pii = { production: configs.judge };
  const joined = await Promise.all(
    ["pii", "judge"].map((id) => evaluators.getById({ id, projectId: PROJECT_ID })),
  );
  const app = createMonitorTestApp({
    evaluators,
    repositories: createMonitorTestRepositories(
      MemoryMonitorRepository.create({ evaluators: joined }),
    ),
    piiAccess: () => NOT_PAID,
  });
  const isOn = async (id: string) => (await app.getById({ id, projectId: PROJECT_ID })).enabled;
  return { app, isOn };
}

describe("given an organization without the plan PII detection needs", () => {
  /** @scenario "PII detection cannot be switched on without the plan" */
  it("refuses to switch it on, and leaves it off", async () => {
    const { app, isOn } = appWithPlan(NOT_PAID);
    const { id } = await app.create(creation({ enabled: false }));

    await expect(app.toggle({ id, projectId: PROJECT_ID, enabled: true })).rejects.toMatchObject(
      PLAN_REQUIRED,
    );
    await expect(
      app.patch({ id, projectId: PROJECT_ID, changes: { enabled: true } }),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(
      app.update({ ...creation({ enabled: true }), mappings: {}, id }),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn(id)).toBe(false);
  });

  /** @scenario "PII detection cannot be switched on without the plan" */
  it("refuses to create one that is on, a guardrail included", async () => {
    const { app } = appWithPlan(NOT_PAID);

    await expect(app.create(creation())).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(
      app.create(creation({ enabled: true, executionMode: "AS_GUARDRAIL" })),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await app.list({ projectId: PROJECT_ID })).toEqual([]);
  });

  /** @scenario "PII detection cannot be switched on without the plan" */
  it("refuses to turn an evaluation that is on into it", async () => {
    const { app } = appWithPlan(NOT_PAID);
    const { id } = await app.create(judge());

    await expect(app.update({ ...creation(), mappings: {}, id })).rejects.toMatchObject(
      PLAN_REQUIRED,
    );
    expect((await app.getById({ id, projectId: PROJECT_ID })).evaluatorId).toBe("judge");
  });

  /** @scenario "A save that names PII detection as the new judge switches it on" */
  it("refuses a save whose new judge is saved after it", async () => {
    const { app } = appWithPlan(NOT_PAID);
    const { id } = await app.create(judge());

    await expect(
      app.update({ ...judge(), checkType: PII_TYPE, mappings: {}, id }),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    expect((await app.getById({ id, projectId: PROJECT_ID })).checkType).not.toBe(PII_TYPE);
  });

  /** @scenario "PII detection at a label counts as PII detection" */
  it("reads the version the label points at, on every write that switches on", async () => {
    const { app } = await appWithLabels();
    const pinned = { ...judge(), evaluatorLabel: "production" };

    await expect(app.create(pinned)).rejects.toMatchObject(PLAN_REQUIRED);
    const off = await app.create({ ...pinned, enabled: false });
    await expect(
      app.toggle({ id: off.id, projectId: PROJECT_ID, enabled: true }),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    const latest = await app.create(judge());
    await expect(app.update({ ...pinned, mappings: {}, id: latest.id })).rejects.toMatchObject(
      PLAN_REQUIRED,
    );
  });

  /** @scenario "PII detection at a label counts as PII detection" */
  it("switches on an evaluator whose label points at an LLM judge", async () => {
    const { app, isOn } = await appWithLabels();
    const { id } = await app.create(creation({ evaluatorLabel: "production", enabled: false }));

    await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

    expect(await isOn(id)).toBe(true);
  });

  /** @scenario "Everything else about PII detection needs no plan" */
  it("switches it off, and renames one that is on", async () => {
    const { app, plan, isOn } = appWithPlan({ kind: "available" });
    const { id } = await app.create(creation());
    plan.access = NOT_PAID;

    await app.patch({ id, projectId: PROJECT_ID, changes: { name: "Names and emails" } });
    expect(await isOn(id)).toBe(true);
    await app.toggle({ id, projectId: PROJECT_ID, enabled: false });
    expect(await isOn(id)).toBe(false);
  });

  /** @scenario "Other evaluations are switched on without the plan" */
  it("switches an LLM judge on", async () => {
    const { app, isOn } = appWithPlan(NOT_PAID);
    const { id } = await app.create({ ...judge(), enabled: false });

    await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

    expect(await isOn(id)).toBe(true);
  });
});

describe("given an organization with the plan", () => {
  /** @scenario "PII detection can be switched on with the plan" */
  it("switches it on", async () => {
    const { app, isOn } = appWithPlan({ kind: "available" });
    const { id } = await app.create(creation({ enabled: false }));

    await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

    expect(await isOn(id)).toBe(true);
  });
});

describe("given an organization with the plan and the PII price", () => {
  const confirmedAt = async (
    app: ReturnType<typeof appWithPlan>["app"],
    id: string,
  ): Promise<Date | null> =>
    (await app.getById({ id, projectId: PROJECT_ID })).piiPriceConfirmedAt ?? null;

  /** @scenario "A yes to the price is saved on the evaluation it was given for" */
  it.each<["toggle" | "create" | "update"]>([["toggle"], ["create"], ["update"]])(
    "saves the yes a %s carries, on that evaluation alone",
    async (write) => {
      const { app } = appWithPlan({ kind: "available" });
      const other = await app.create(creation());
      const { id } = await app.create(
        creation(write === "create" ? { confirmsPiiPrice: true } : { enabled: true }),
      );
      if (write === "toggle") {
        await app.toggle({ id, projectId: PROJECT_ID, enabled: true, confirmsPiiPrice: true });
      }
      if (write === "update")
        await app.update({ ...creation(), mappings: {}, id, confirmsPiiPrice: true });

      expect(await confirmedAt(app, id)).toBeInstanceOf(Date);
      expect(await confirmedAt(app, other.id)).toBeNull();
    },
  );

  /** @scenario "PII detection switched on without a yes has none saved" */
  it("switches on without a yes, and saves none", async () => {
    const { app, isOn } = appWithPlan({ kind: "available" });
    const { id } = await app.create(creation({ enabled: false }));

    await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

    expect(await isOn(id)).toBe(true);
    expect(await confirmedAt(app, id)).toBeNull();
  });

  /** @scenario "A yes to the price is saved on the evaluation it was given for" */
  it("tells the gateway of a guardrail's yes, and saves none on another evaluator", async () => {
    const { app } = appWithPlan({ kind: "available" });
    await app.create(creation({ executionMode: "AS_GUARDRAIL", confirmsPiiPrice: true }));
    const { id } = await app.create({ ...judge(), confirmsPiiPrice: true });

    const [guardrail] = await app.listEnabledGuardrailMonitors({
      projectId: PROJECT_ID,
      evaluatorIds: ["pii"],
    });
    expect(guardrail?.piiPriceConfirmedAt).toBeInstanceOf(Date);
    expect(await confirmedAt(app, id)).toBeNull();
  });
});
