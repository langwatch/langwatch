/**
 * @vitest-environment node
 * Every write that switches paid PII detection on asks for the plan.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type PiiCheckTerms,
  PiiCheckTermsUnreadError,
  type PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import type { MonitorCreateInput } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { monitorRow } from "../../services/__tests__/monitor-move.fixture.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
} from "./monitor.fixture.ts";

const PROJECT_ID = "project-1";
const PII_TYPE = "presidio/pii_detection";
const NOT_PAID: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
const PLAN_REQUIRED = { code: "pii_model_plan_required" };
const ADMIN_ONLY = { code: "pii_checks_price_admin_only", httpStatus: 403 };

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

type Terms = PiiCheckTerms["terms"];

const CHARGED: Terms = { kind: "charged", by: "checks_price", since: 0 };

/** An app whose plan the test changes, as an organization's does between two writes. */
function appWithPlan(access: PiiEvaluationAccess, terms: Terms = CHARGED) {
  const plan = { access, terms };
  const app = createMonitorTestApp({
    evaluators: new FakeMonitorEvaluators(["pii", "judge"], {
      pii: { evaluatorType: PII_TYPE, settings: {} },
      judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Polite?" } },
    }),
    piiAccess: () => plan.access,
    piiTerms: () => plan.terms,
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
  it("refuses a free plan whose traces LangWatch pays for", async () => {
    const { app, isOn } = appWithPlan({ kind: "not_paid", reason: "plan_required" });
    const { id } = await app.create(creation({ enabled: false }));

    await expect(app.toggle({ id, projectId: PROJECT_ID, enabled: true })).rejects.toMatchObject(
      PLAN_REQUIRED,
    );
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

  /** @scenario "Asking what a write would switch on refuses PII detection without the plan" */
  it("refuses the previews of a create, a toggle and an update", async () => {
    const { app, isOn } = appWithPlan(NOT_PAID);
    const { id } = await app.create(creation({ enabled: false }));
    const target = { id, projectId: PROJECT_ID };
    const asker = { askerId: null };

    await expect(app.previewCreate(creation(), asker)).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(app.previewEnable(target, asker)).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(
      app.previewPatch({ ...target, changes: { enabled: true } }, asker),
    ).rejects.toMatchObject(PLAN_REQUIRED);
    expect(await isOn(id)).toBe(false);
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

  /** @scenario "PII detection at a label counts as PII detection" */
  it("turns an LLM judge into a PII evaluator whose label points at an LLM judge", async () => {
    const { app } = await appWithLabels();
    const { id } = await app.create(judge());

    await app.update({ ...creation({ evaluatorLabel: "production" }), mappings: {}, id });

    const saved = await app.getById({ id, projectId: PROJECT_ID });
    expect(saved).toMatchObject({ enabled: true, evaluatorId: "pii" });
    expect(saved.piiEnabledAt ?? null).toBeNull();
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

describe("given an organization whose admin has not accepted the price of PII checks", () => {
  const notAccepted = () =>
    appWithPlan({ kind: "not_paid", reason: "price_not_accepted" }, { kind: "not_accepted" });

  /** @scenario "No write switches PII detection on before an admin accepted the price" */
  it("refuses every write and preview that switches it on, and writes nothing", async () => {
    const { app, isOn } = notAccepted();
    const { id } = await app.create(creation({ enabled: false }));
    const target = { id, projectId: PROJECT_ID };

    const writes = [
      () => app.create(creation()),
      () => app.create(creation({ executionMode: "AS_GUARDRAIL" })),
      () => app.toggle({ ...target, enabled: true }),
      () => app.patch({ ...target, changes: { enabled: true } }),
      () => app.update({ ...creation({ enabled: true }), mappings: {}, id }),
      () => app.previewCreate(creation(), { askerId: null }),
    ];
    for (const write of writes) await expect(write()).rejects.toMatchObject(ADMIN_ONLY);

    expect(await isOn(id)).toBe(false);
    expect(await app.list({ projectId: PROJECT_ID })).toHaveLength(1);
  });

  /** @scenario "No write switches PII detection on before an admin accepted the price" */
  it("saves it switched off, and an LLM judge switched on", async () => {
    const { app, isOn } = notAccepted();

    const off = await app.create(creation({ enabled: false }));
    const on = await app.create(judge());

    expect(await isOn(off.id)).toBe(false);
    expect(await isOn(on.id)).toBe(true);
  });

  /** @scenario "Switching on PII detection that is on already asks nothing" */
  it("keeps one on that is switched on again", async () => {
    const { app, plan, isOn } = appWithPlan({ kind: "available" });
    const { id } = await app.create(creation());
    plan.terms = { kind: "not_accepted" };

    await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

    expect(await isOn(id)).toBe(true);
  });

  /** @scenario "Terms that cannot be read refuse the switch and say to try again" */
  it("refuses the switch by name while its terms cannot be read", async () => {
    const app = createMonitorTestApp({
      evaluators: new FakeMonitorEvaluators(["pii"], {
        pii: { evaluatorType: PII_TYPE, settings: {} },
      }),
      privacy: {
        getPiiCheckTerms: async () => {
          throw new PiiCheckTermsUnreadError({ cause: new Error("the store is down") });
        },
      },
    });
    const { id } = await app.create(creation({ enabled: false }));

    await expect(app.toggle({ id, projectId: PROJECT_ID, enabled: true })).rejects.toMatchObject({
      code: "pii_check_terms_unread",
    });
    expect((await app.getById({ id, projectId: PROJECT_ID })).enabled).toBe(false);
  });

  /** @scenario "Once the price is accepted anyone who may edit switches PII detection on" */
  it.each<Terms>([CHARGED, { kind: "kept_free" }, { kind: "licensed" }])(
    "switches it on under the terms $kind",
    async (terms) => {
      const { app, plan, isOn } = notAccepted();
      const { id } = await app.create(creation({ enabled: false }));
      plan.terms = terms;
      plan.access = { kind: "available" };

      await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

      expect(await isOn(id)).toBe(true);
    },
  );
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

/** PII detection an experiment publishes switched on. */
const published = {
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
};

describe("given an experiment that judges with PII detection", () => {
  /** @scenario "Publishing PII detection from an experiment needs the plan when that switches it on" */
  it("refuses to publish it without the plan, and writes nothing", async () => {
    const { app } = appWithPlan(NOT_PAID);

    await expect(app.upsertForExperiment(published)).rejects.toMatchObject(PLAN_REQUIRED);

    expect(await app.list({ projectId: PROJECT_ID })).toEqual([]);
  });

  /** @scenario "Publishing PII detection from an experiment needs the plan when that switches it on" */
  it("keeps one that is already on, also after the plan ended", async () => {
    const { app, plan, isOn } = appWithPlan({ kind: "available" });
    const { id } = await app.upsertForExperiment(published);
    plan.access = NOT_PAID;

    await app.upsertForExperiment({ ...published, name: "Names and emails" });

    expect(await isOn(id)).toBe(true);
  });
});

describe("given a server that cannot tell whether PII detection is paid for", () => {
  /** @scenario "PII detection is switched on when the server cannot tell whether the plan includes it" */
  it.each<PiiEvaluationAccess>([{ kind: "unknown" }, { kind: "not_configured" }])(
    "switches it on and records when, with access $kind",
    async (access) => {
      const { app, isOn } = appWithPlan(access);
      const { id } = await app.create(creation({ enabled: false }));

      await app.toggle({ id, projectId: PROJECT_ID, enabled: true });

      expect(await isOn(id)).toBe(true);
      const { piiEnabledAt } = await app.getById({ id, projectId: PROJECT_ID });
      expect(piiEnabledAt).toBeInstanceOf(Date);
    },
  );
});

describe("given PII detection that is on since before its price", () => {
  /** An app over one stored row, on without a date, as the release before the price left it. */
  async function appWithOldRow({
    experimentId = null,
    piiAccess,
  }: { experimentId?: string | null; piiAccess?: () => PiiEvaluationAccess } = {}) {
    const evaluators = new FakeMonitorEvaluators(["pii"], {
      pii: { evaluatorType: PII_TYPE, settings: {} },
    });
    const pii = await evaluators.getById({ id: "pii", projectId: PROJECT_ID });
    const row = monitorRow({
      id: "monitor-old",
      projectId: PROJECT_ID,
      checkType: PII_TYPE,
      evaluatorId: "pii",
      experimentId,
    });
    const repository = MemoryMonitorRepository.create({ seed: [{ ...row, evaluator: pii }] });
    const app = createMonitorTestApp({
      evaluators,
      repositories: createMonitorTestRepositories(repository),
      ...(piiAccess ? { piiAccess } : {}),
    });
    const stored = () => app.getById({ id: row.id, projectId: PROJECT_ID });
    const switchOff = () =>
      repository.recordMove({
        id: row.id,
        projectId: PROJECT_ID,
        revision: fromDate(row.updatedAt),
        readCheckType: PII_TYPE,
        checkType: PII_TYPE,
        switchOff: true,
      });
    return { app, repository, row, stored, switchOff };
  }

  /** @scenario "A save that read PII detection on does not undo the move's switch-off" */
  it("stays off when the move switches it off before a save that says on writes", async () => {
    const { app, repository, row, stored, switchOff } = await appWithOldRow();
    const write = repository.update.bind(repository);
    const update = vi.spyOn(repository, "update").mockImplementationOnce(async (input) => {
      await switchOff();
      return write(input);
    });

    await app.update({
      ...creation({ enabled: true, name: "Names and emails" }),
      mappings: {},
      id: row.id,
    });

    expect(update).toHaveBeenCalledTimes(2);
    expect(await stored()).toMatchObject({ enabled: false, name: "Names and emails" });
  });

  /** @scenario "A save that read PII detection on does not undo the move's switch-off" */
  it("asks for no plan when the move switches it off while that save is being checked", async () => {
    const { app, repository, row, stored, switchOff } = await appWithOldRow({
      piiAccess: () => NOT_PAID,
    });
    const find = repository.findById.bind(repository);
    vi.spyOn(repository, "findById").mockImplementationOnce(async (input) => {
      await switchOff();
      return find(input);
    });

    await app.update({
      ...creation({ enabled: true, name: "Names and emails" }),
      mappings: {},
      id: row.id,
    });

    expect(await stored()).toMatchObject({ enabled: false, name: "Names and emails" });
  });

  /** @scenario "A publish that read PII detection on does not undo the move's switch-off" */
  it("stays off when the move switches it off before an experiment publishes it again", async () => {
    const { app, repository, stored, switchOff } = await appWithOldRow({
      experimentId: published.experimentId,
    });
    const write = repository.upsertForExperiment.bind(repository);
    const upsert = vi
      .spyOn(repository, "upsertForExperiment")
      .mockImplementationOnce(async (input) => {
        await switchOff();
        return write(input);
      });

    await app.upsertForExperiment({ ...published, name: "Names and emails" });

    expect(upsert).toHaveBeenCalledTimes(2);
    expect(await stored()).toMatchObject({ enabled: false, name: "Names and emails" });
  });
});

describe("given an organization that reached its monthly maximum for PII checks", () => {
  const pausedUntil = Date.UTC(2027, 0, 1);
  const amounts = { monthlyMaximumNanoUsd: 100_000_000_000, usedNanoUsd: 100_400_000_000 };
  const termsFor = (permissions: AuthzApi["hasProjectPermission"]) =>
    createMonitorTestApp({
      permissions: createApiFixture<AuthzApi>({ hasProjectPermission: permissions }),
      privacy: { getPiiCheckTerms: async () => ({ terms: CHARGED, ...amounts, pausedUntil }) },
    }).getPiiCheckTerms({ projectId: PROJECT_ID, viewer: { id: "user_ada" } });

  /** @scenario "The page is told what the organization used of its maximum" */
  it("answers the maximum, what is used and until when, without who accepted the price", async () => {
    expect(await termsFor(async () => true)).toEqual({ kind: "charged", ...amounts, pausedUntil });
  });

  /** @scenario "The page is told what the organization used of its maximum" */
  it("answers neither amount to a member who may not see cost", async () => {
    const terms = await termsFor(async ({ permission }) => permission !== "cost:view");

    expect(terms).toEqual({
      kind: "charged",
      monthlyMaximumNanoUsd: null,
      usedNanoUsd: null,
      pausedUntil,
    });
  });
});
