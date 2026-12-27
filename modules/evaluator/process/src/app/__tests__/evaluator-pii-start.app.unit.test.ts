/**
 * What a new version or a moved label may start before the price of PII checks is accepted.
 * @see modules/evaluator/specs/evaluator-versioning.feature
 */
import type { PiiCheckTerms, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const evaluatorId = "evaluator_1";
const ada = { type: "user", id: "user_ada" } as const;
const ADMIN_ONLY = { code: "pii_checks_price_admin_only" };

const PII = { evaluatorType: "presidio/pii_detection", settings: {} };
const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is it polite?" },
};

type Check = Readonly<{
  evaluatorId?: string;
  evaluatorLabel: string | null;
  enabled?: boolean;
  usesMonitor?: boolean;
}>;

/** An evaluator whose versions hold these judges, run by these checks. */
async function evaluatorWith({
  versions = [JUDGE],
  production,
  monitors = [],
  guardrails = [],
  unreadable,
}: {
  versions?: readonly (typeof PII | typeof JUDGE)[];
  /** The version "production" points at. */
  production?: number;
  monitors?: readonly Check[];
  guardrails?: readonly Check[];
  unreadable?: "monitors" | "guardrails";
}) {
  const plan: { terms: PiiCheckTerms["terms"]; access: PiiEvaluationAccess } = {
    terms: { kind: "licensed" },
    access: { kind: "available" },
  };
  const during: { check?: () => Promise<unknown> } = {};
  const rowsOf = (checks: readonly Check[], of: "monitors" | "guardrails") => async () => {
    const { check } = during;
    delete during.check;
    await check?.();
    if (unreadable === of) throw new Error("the store is down");
    return checks.map((check) => ({ enabled: true, usesMonitor: false, evaluatorId, ...check }));
  };
  const { app } = createEvaluatorTestApp({
    channels: {
      monitors: createApiFixture<MonitorApi>({ list: rowsOf(monitors, "monitors") as never }),
      guardrails: createApiFixture<GatewayApi>({
        findGuardrailsStoppedBy: async () => [],
        listGuardrails: rowsOf(guardrails, "guardrails") as never,
      }),
    },
    privacy: {
      getPiiEvaluationAccess: async () => plan.access,
      getPiiCheckTerms: async () => ({
        terms: plan.terms,
        monthlyMaximumNanoUsd: null,
        usedNanoUsd: null,
        pausedUntil: null,
      }),
    },
  });
  const [first, ...later] = versions;
  await app.create({
    id: evaluatorId,
    projectId,
    name: "Politeness",
    slug: "politeness",
    type: "evaluator",
    config: first!,
    caller: ada,
  });
  for (const config of later) {
    await app.update({ id: evaluatorId, projectId, data: { config }, caller: ada });
  }
  if (production !== undefined) {
    await app.assignLabel({ projectId, evaluatorId, label: "production", version: production });
  }
  plan.terms = { kind: "not_accepted" };
  const latest = async () => (await app.listVersions({ projectId, evaluatorId })).versions[0]!;
  const save = (config: typeof PII | typeof JUDGE = PII) =>
    app.update({ id: evaluatorId, projectId, data: { config }, caller: ada });
  const move = (version: number) =>
    app.assignLabel({ projectId, evaluatorId, label: "production", version });
  const labels = async () => (await app.listVersions({ projectId, evaluatorId })).labels;
  return { app, plan, during, latest, save, move, labels };
}

describe("given a price of PII checks that no admin accepted", () => {
  /** @scenario "A new version starts PII detection only once an admin accepted the price" */
  it.each([
    { by: "an online evaluation on the latest version", monitors: [{ evaluatorLabel: null }] },
    { by: "an online evaluation at a label that is not set", monitors: [{ evaluatorLabel: "qa" }] },
    { by: "a gateway guardrail", guardrails: [{ evaluatorLabel: null }] },
    { by: "checks that cannot be read", unreadable: "monitors" as const },
    { by: "guardrails that cannot be read", unreadable: "guardrails" as const },
  ])("refuses a version that detects PII when it is run by $by", async ({ by: _by, ...checks }) => {
    const { save, latest, plan } = await evaluatorWith(checks);

    await expect(save()).rejects.toMatchObject(ADMIN_ONLY);
    expect(await latest()).toMatchObject({ version: 1 });

    plan.terms = { kind: "charged", by: "checks_price", since: 0 };
    await save();
    expect(await latest()).toMatchObject({ version: 2 });
  });

  /** @scenario "A new version starts PII detection only once an admin accepted the price" */
  it("refuses to restore an older version that detects PII", async () => {
    const { app, plan, latest } = await evaluatorWith({
      versions: [PII, JUDGE],
      monitors: [{ evaluatorLabel: null }],
    });
    const restore = () => app.restoreVersion({ projectId, evaluatorId, version: 1, caller: ada });

    await expect(restore()).rejects.toMatchObject(ADMIN_ONLY);
    expect(await latest()).toMatchObject({ version: 2 });

    plan.terms = { kind: "charged", by: "checks_price", since: 0 };
    await expect(restore()).resolves.toEqual({ saved: true, version: 3 });
  });

  /** @scenario "A save that would be refused shows no card" */
  it("refuses what a card would ask about while the price is not accepted", async () => {
    const { app } = await evaluatorWith({
      versions: [PII, JUDGE],
      production: 2,
      monitors: [{ evaluatorLabel: null }, { evaluatorLabel: "production" }],
    });
    const scope = { projectId, evaluatorId };
    const previews = [
      () => app.previewUpdate({ id: evaluatorId, projectId, data: { config: PII } }),
      () => app.previewRestore({ ...scope, version: 1 }),
      () => app.previewLabel({ ...scope, label: "production", version: 1 }),
    ];

    for (const preview of previews) await expect(preview()).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "A label moves to PII detection only once an admin accepted the price" */
  it.each([
    { by: "an online evaluation", monitors: [{ evaluatorLabel: "production" }] },
    { by: "a gateway guardrail", guardrails: [{ evaluatorLabel: "production" }] },
    { by: "checks that cannot be read", unreadable: "guardrails" as const },
  ])("refuses to move or take off a label followed by $by", async ({ by: _by, ...checks }) => {
    const { app, move, labels, plan } = await evaluatorWith({
      versions: [JUDGE, PII],
      production: 1,
      ...checks,
    });

    await expect(move(2)).rejects.toMatchObject(ADMIN_ONLY);
    await expect(
      app.removeLabel({ projectId, evaluatorId, label: "production" }),
    ).rejects.toMatchObject(ADMIN_ONLY);
    expect(await labels()).toMatchObject([{ label: "production", version: 1 }]);

    plan.terms = { kind: "charged", by: "checks_price", since: 0 };
    await move(2);
    expect(await labels()).toMatchObject([{ label: "production", version: 2 }]);
  });

  /** @scenario "A version or a label that starts no PII check asks for no price" */
  it.each([
    { of: "nothing", checks: {} },
    { of: "one that is off", checks: { monitors: [{ evaluatorLabel: null, enabled: false }] } },
    {
      of: "a guardrail that uses an online evaluation",
      checks: { guardrails: [{ evaluatorLabel: null, usesMonitor: true }] },
    },
    {
      of: "one at a label on another version",
      checks: { monitors: [{ evaluatorLabel: "production" }] },
    },
  ])("writes a version that detects PII when it reaches $of", async ({ checks }) => {
    const { save, latest } = await evaluatorWith({ production: 1, ...checks });

    await save();

    expect(await latest()).toMatchObject({ version: 2 });
  });

  /** @scenario "A version or a label that starts no PII check asks for no price" */
  it("writes another judge, and a version of one that detects PII already", async () => {
    const running = { monitors: [{ evaluatorLabel: null }] };
    const judge = await evaluatorWith(running);
    await judge.save({ ...JUDGE, settings: { ...JUDGE.settings, prompt: "Is it kind?" } });
    expect(await judge.latest()).toMatchObject({ version: 2 });

    const pii = await evaluatorWith({ versions: [PII], ...running });
    await pii.save({ ...PII, settings: { min_threshold: 0.4 } });
    expect(await pii.latest()).toMatchObject({ version: 2 });
  });

  /** @scenario "A version or a label that starts no PII check asks for no price" */
  it("moves a label that is followed by a check at another one only", async () => {
    const { move, labels } = await evaluatorWith({
      versions: [JUDGE, PII],
      production: 1,
      monitors: [{ evaluatorLabel: "staging" }, { evaluatorLabel: null }],
    });

    await move(2);

    expect(await labels()).toMatchObject([{ label: "production", version: 2 }]);
  });

  /** @scenario "A version or a label that starts no PII check asks for no price" */
  it("lets the upgrade write its own version, and any version without the plan", async () => {
    const { app, plan, save, latest } = await evaluatorWith({
      monitors: [{ evaluatorLabel: null }],
    });
    await app.update({
      id: evaluatorId,
      projectId,
      data: { config: PII },
      caller: { type: "system" },
    });
    expect(await latest()).toMatchObject({ version: 2 });

    await save(JUDGE);
    plan.access = { kind: "plan_required", selfHosted: false };
    await save();
    expect(await latest()).toMatchObject({ version: 4 });
  });

  /** @scenario "A new version starts PII detection only once an admin accepted the price" */
  it("refuses to bring a running copy up to date with a source that detects PII", async () => {
    const source = { evaluatorId: "evaluator_source", projectId: "project-2" };
    const copy = { evaluatorId: "evaluator_copy", projectId };
    const { app } = await evaluatorWith({ monitors: [{ ...copy, evaluatorLabel: null }] });
    await app.create({
      id: source.evaluatorId,
      projectId: source.projectId,
      name: "Source",
      type: "evaluator",
      config: JUDGE,
      caller: ada,
    });
    await app.copy({
      evaluatorId: source.evaluatorId,
      sourceProjectId: source.projectId,
      projectId,
      newEvaluatorId: copy.evaluatorId,
      actorId: ada.id,
    });
    await app.update({
      id: source.evaluatorId,
      projectId: source.projectId,
      data: { config: PII },
      caller: ada,
    });

    await expect(app.pushToCopies({ ...source, actorId: ada.id })).rejects.toMatchObject(
      ADMIN_ONLY,
    );
    await expect(app.syncFromSource({ ...copy, actorId: ada.id })).rejects.toMatchObject(
      ADMIN_ONLY,
    );
    expect((await app.listVersions(copy)).versions).toHaveLength(1);
  });

  /** @scenario "A new version starts PII detection only once an admin accepted the price" */
  it.each(["pushToCopies", "syncFromSource"] as const)(
    "writes the source it checked when that changes during %s",
    async (write) => {
      const source = { evaluatorId: "evaluator_source", projectId: "project-2" };
      const copy = { evaluatorId: "evaluator_copy", projectId };
      const { app, during } = await evaluatorWith({});
      await app.create({
        id: source.evaluatorId,
        projectId: source.projectId,
        name: "Source",
        type: "evaluator",
        config: JUDGE,
        caller: ada,
      });
      await app.copy({
        evaluatorId: source.evaluatorId,
        sourceProjectId: source.projectId,
        projectId,
        newEvaluatorId: copy.evaluatorId,
        actorId: ada.id,
      });
      const change = (config: typeof PII | typeof JUDGE) =>
        app.update({
          id: source.evaluatorId,
          projectId: source.projectId,
          data: { config },
          caller: ada,
        });
      await change(PII);
      during.check = () => change(JUDGE);

      await app[write]({ ...(write === "pushToCopies" ? source : copy), actorId: ada.id });

      expect(during.check).toBeUndefined();
      expect(
        (await app.getById({ id: source.evaluatorId, projectId: source.projectId })).config,
      ).toMatchObject(JUDGE);
      expect((await app.getById({ id: copy.evaluatorId, projectId })).config).toMatchObject(PII);
    },
  );
});
