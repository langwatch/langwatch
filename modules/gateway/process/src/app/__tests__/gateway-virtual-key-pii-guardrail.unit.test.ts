/**
 * @vitest-environment node
 * A virtual key starts a guardrail that detects PII only once its price is accepted, by any door.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  DataPrivacyApi,
  PiiCheckTerms,
  PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { memoryVirtualKeySeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import {
  builtIn,
  decisionJudge,
  evaluatorsOf,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayModule } from "../gateway.app.ts";

const ORGANIZATION_ID = "org_1";
const ADMIN_ONLY = { code: "pii_checks_price_admin_only" };
const secrets = new ScopedSecrets(async (handle, build) =>
  build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? "test-virtual-key-pepper" : undefined),
);

type Terms = PiiCheckTerms["terms"];

const CHARGED: Terms = { kind: "charged", by: "checks_price", since: 0 };
const NOT_ACCEPTED: Terms = { kind: "not_accepted" };

const accessUnder = (terms: Terms): PiiEvaluationAccess =>
  terms.kind === "not_accepted"
    ? { kind: "not_paid", reason: "price_not_accepted" }
    : { kind: "available" };

/** A key without guardrails in "demo", which has one that detects PII and one that does not. */
async function gatewayUnder(terms: Terms, access?: PiiEvaluationAccess) {
  const plan = { terms };
  const store = MemoryGatewayStore.create({
    teams: [{ id: "team_1", organizationId: ORGANIZATION_ID, name: "Platform", slug: "platform" }],
  });
  const { repositories } = new MemoryGatewayRepositories(store);
  await repositories.virtualKeys.create({
    ...memoryVirtualKeySeed({ id: "vk_demo", name: "demo", organizationId: ORGANIZATION_ID }),
    scopes: [{ scopeType: "PROJECT", scopeId: "demo" }],
    traceProjectId: "demo",
  });
  const guardrailOn = (evaluatorId: string, usesMonitor = false) =>
    repositories.guardrails.create({
      projectId: "demo",
      actorUserId: "ian",
      name: evaluatorId,
      evaluatorId,
      evaluatorLabel: null,
      variables: { input: "input" },
      usesMonitor,
      direction: "PRE",
    });
  const pii = await guardrailOn("pii");
  const older = await guardrailOn("older-pii");
  const unread = await guardrailOn("unread-pii");
  const judge = await guardrailOn("judge");
  const watched = await guardrailOn("judge", true);
  const app = await GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      projects: createApiFixture<ProjectApi>({
        findIdentity: async (id) => ({
          id,
          name: id,
          slug: id,
          teamId: "team_1",
          organizationId: ORGANIZATION_ID,
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        }),
        resolveTraceDestination: async () => ({
          outcome: "resolved",
          project: { id: "demo", teamId: "team_1", archivedAt: null, kind: "application" },
        }),
        listTraceDestinations: async (ids) =>
          ids.map((id) => ({ id, teamId: "team_1", archivedAt: null, kind: "application" })),
      }),
      evaluators: evaluatorsOf({
        pii: { versions: [builtIn("presidio/pii_detection")] },
        "older-pii": {
          versions: [builtIn("presidio/pii_detection")],
          detectedPiiBeforePayer: true,
        },
        "unread-pii": {
          versions: [builtIn("presidio/pii_detection")],
          detectedPiiBeforePayer: "unreadable",
        },
        judge: { versions: [decisionJudge] },
      }),
      evaluations: createApiFixture({}),
      monitors: createApiFixture<MonitorApi>({
        listEnabledGuardrailMonitors: async ({ evaluatorIds }) =>
          evaluatorIds.map((id) => ({
            id: `monitor_${id}`,
            evaluatorId: id,
            checkType: "presidio/pii_detection",
            parameters: {},
          })),
      }),
      organizations: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture({}),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture({}),
      licensing: createApiFixture({}),
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getPiiEvaluationAccess: async () => access ?? accessUnder(plan.terms),
        getPiiCheckTerms: async () => ({
          terms: plan.terms,
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: 0,
          pausedUntil: null,
        }),
      }),
      billing: createApiFixture({}),
      retention: createApiFixture({}),
    },
    repositories,
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: "https://app.acme.example",
      baseUrl: void 0,
      publicUrl: void 0,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
      modelsOrgRpm: 0,
    },
    resources: new ResourceScope(),
    secrets,
  });
  const configOf = (...guardrailIds: string[]) => ({
    guardrailAttachments: [{ direction: "pre" as const, guardrailIds }],
  });
  const keys = () => repositories.virtualKeys.findUnrevokedInOrganization(ORGANIZATION_ID);
  const update = (...guardrailIds: string[]) =>
    app.updateVirtualKey({
      id: "vk_demo",
      organizationId: ORGANIZATION_ID,
      actorUserId: "ian",
      config: configOf(...guardrailIds),
    });
  const createIn =
    (project: { traceProjectId?: string | null }) =>
    (...guardrailIds: string[]) =>
      app.createVirtualKey({
        organizationId: ORGANIZATION_ID,
        actorUserId: "ian",
        name: "new",
        scopes: [{ scopeType: "PROJECT", scopeId: "demo" }],
        ...project,
        config: configOf(...guardrailIds),
      });
  const create = createIn({ traceProjectId: "demo" });
  const guardrails = {
    pii: pii.id,
    older: older.id,
    unread: unread.id,
    judge: judge.id,
    onMonitor: watched.id,
  };
  return { app, plan, keys, update, create, createIn, ...guardrails };
}

describe("given an organization where no admin has accepted the price of PII checks", () => {
  /** @scenario "A key created with a guardrail that detects PII needs the accepted price" */
  it("refuses to create a key with one, and writes no key", async () => {
    const { create, keys, pii, judge } = await gatewayUnder(NOT_ACCEPTED);

    await expect(create(judge, pii)).rejects.toMatchObject(ADMIN_ONLY);

    expect(await keys()).toHaveLength(1);
  });

  /** @scenario "A key created with a guardrail that detects PII needs the accepted price" */
  it.each([{}, { traceProjectId: null }])(
    "refuses it in the project of its scope when it names %o",
    async (project) => {
      const { createIn, keys, pii, judge } = await gatewayUnder(NOT_ACCEPTED);
      const create = createIn(project);

      await expect(create(pii)).rejects.toMatchObject(ADMIN_ONLY);
      expect(await keys()).toHaveLength(1);
      await create(judge);
      expect(await keys()).toHaveLength(2);
    },
  );

  /** @scenario "A key created with a guardrail that detects PII needs the accepted price" */
  it("refuses one whose online evaluation detects PII", async () => {
    const { create, update, onMonitor } = await gatewayUnder(NOT_ACCEPTED);

    await expect(create(onMonitor)).rejects.toMatchObject(ADMIN_ONLY);
    await expect(update(onMonitor)).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "Attaching a guardrail that detects PII to a key needs the accepted price" */
  it("refuses it when the same edit leaves the trace project to the key's scope", async () => {
    const { app, plan, pii, judge, update } = await gatewayUnder(CHARGED);
    const edit = {
      id: "vk_demo",
      organizationId: ORGANIZATION_ID,
      actorUserId: "ian",
      traceProjectId: null,
    };
    const attaching = (id: string) => ({
      ...edit,
      config: { guardrailAttachments: [{ direction: "pre" as const, guardrailIds: [id] }] },
    });
    plan.terms = NOT_ACCEPTED;

    await expect(app.updateVirtualKey(attaching(pii))).rejects.toMatchObject(ADMIN_ONLY);
    await expect(app.updateVirtualKey(attaching(judge))).resolves.toMatchObject({ id: "vk_demo" });
    await expect(update(pii)).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "Attaching a guardrail that detects PII to a key needs the accepted price" */
  it("refuses to attach one to a key, and attaches any other", async () => {
    const { update, pii, judge } = await gatewayUnder(NOT_ACCEPTED);

    await expect(update(pii)).rejects.toMatchObject(ADMIN_ONLY);
    await expect(update(judge)).resolves.toMatchObject({ id: "vk_demo" });
  });

  /** @scenario "Attaching a guardrail that detects PII to a key needs the accepted price" */
  it("asks nothing of one the key already runs, nor of a rename", async () => {
    const { app, update, plan, pii, judge } = await gatewayUnder(CHARGED);
    await update(pii);
    plan.terms = NOT_ACCEPTED;

    await expect(update(pii, judge)).resolves.toMatchObject({ id: "vk_demo" });
    const rename = { id: "vk_demo", organizationId: ORGANIZATION_ID, actorUserId: "ian" };
    await expect(app.updateVirtualKey({ ...rename, name: "renamed" })).resolves.toMatchObject({
      name: "renamed",
    });
  });
});

describe("given a guardrail whose evaluator detected PII before the price", () => {
  /** @scenario "A guardrail whose evaluator is older than the price is attached to a key without a payer" */
  it.each<{ payer: string; access: PiiEvaluationAccess }>([
    { payer: "on the free plan", access: { kind: "plan_required", selfHosted: false } },
    {
      payer: "whose traces LangWatch pays for",
      access: { kind: "not_paid", reason: "plan_required" },
    },
    {
      payer: "where no admin accepted the price",
      access: { kind: "not_paid", reason: "price_not_accepted" },
    },
  ])("is attached to a key in an organization $payer", async ({ access }) => {
    const { create, update, keys, older } = await gatewayUnder(NOT_ACCEPTED, access);

    await create(older);
    await update(older);
    await update();
    await update(older);

    const attached = (await keys()).map(({ config }) => JSON.stringify(config).includes(older));
    expect(attached).toEqual([true, true]);
  });

  /** @scenario "A guardrail whose evaluator is older than the price is attached to a key without a payer" */
  it("is attached when its evaluator cannot be read", async () => {
    const { update, unread, pii } = await gatewayUnder(NOT_ACCEPTED);

    await expect(update(unread)).resolves.toBeDefined();
    await expect(update(unread, pii)).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "A guardrail whose evaluator is older than the price is attached to a key without a payer" */
  it("is refused together with a newer one", async () => {
    const { create, update, older, pii } = await gatewayUnder(NOT_ACCEPTED);

    await expect(create(older, pii)).rejects.toMatchObject(ADMIN_ONLY);
    await expect(update(older, pii)).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "A guardrail whose evaluator is older than the price is attached to a key without a payer" */
  it("is refused while the model would answer it and no admin accepted the price", async () => {
    const { update, older } = await gatewayUnder(NOT_ACCEPTED, { kind: "available" });

    await expect(update(older)).rejects.toMatchObject(ADMIN_ONLY);
  });

  /** @scenario "A guardrail whose evaluator is older than the price is attached to a key without a payer" */
  it("is refused on a self-hosted server without the licence", async () => {
    const access: PiiEvaluationAccess = { kind: "plan_required", selfHosted: true };
    const { update, older } = await gatewayUnder(NOT_ACCEPTED, access);

    await expect(update(older)).rejects.toMatchObject({ code: "pii_model_plan_required" });
  });
});

describe("given an organization whose admin accepted the price of PII checks", () => {
  /** @scenario "A key created with a guardrail that detects PII needs the accepted price" */
  it("creates a key with one", async () => {
    const { create, keys, pii } = await gatewayUnder(CHARGED);

    await create(pii);

    expect(await keys()).toHaveLength(2);
  });
});
