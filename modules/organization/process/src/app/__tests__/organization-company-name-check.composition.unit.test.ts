/**
 * Screening through `OrganizationModule.create` over memory and the real pipeline (ADR-223): a
 * rename is screened on the `company` door; the model switch and prompt project decide asking.
 * @see specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import { createTenantId, EventSourcing } from "@langwatch/eventing";
import { EventStoreMemory, InMemoryProcessStore, SteppedQueue } from "@langwatch/eventing/testing";
import {
  SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT,
  SIGN_UP_DECISION_PROMPT_HANDLE,
  SIGN_UP_DECISION_PROMPT_TAG,
  SIGN_UP_SCREENED_EVENT_TYPE,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionPromptChannel } from "../../channels/memory/memory.sign-up-decision-prompt.channel.ts";
import { SIGN_UP_SCREENING_AGGREGATE_TYPE } from "../../eventing/sign-up-screening.events.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-1";
const ADMIN = { id: "user-admin" };
/** A self-hosted installation's own project holding the question's prompt. */
const OWN_PROMPT_PROJECT = "project_own_screening";
const PROMPT_TEXT = JSON.stringify({
  instructions: "Decide whether this sign-up is a real person or company.",
  options: [
    { name: "allow", description: "An ordinary person or company." },
    { name: "refuse", description: "Opened in bulk." },
  ],
});

/** An organization named "Northwind Traders" and its admin, on the deployment described. */
async function application({
  isSaas = false,
  signUp = {},
  keys = { sign_ups: true, companies: true },
}: {
  isSaas?: boolean;
  /** Which screening gateway keys the deployment holds; both unless a test says otherwise. */
  keys?: Readonly<{ sign_ups: boolean; companies: boolean }>;
  /** Overrides of the sign-up settings; an explicit undefined leaves a setting unset. */
  signUp?: Partial<
    Record<"screening" | "screeningModel", "watch" | "enforce" | "off" | undefined>
  > & {
    screeningPromptProject?: string;
  };
} = {}) {
  const permissions = TestAuthzApi.create({
    people: [{ id: ADMIN.id, name: "Ana", email: "ana@acme.test" }],
  });
  const memory = MemoryOrganizationDatabase.create();
  const base = organizationModuleSetup({
    permissions,
    memory,
    users: createApiFixture<UserApi>(
      {
        findById: async () =>
          createApiFixture<UserProfile>({ email: "ana@acme.test", name: "Ana" }, "UserProfile"),
      },
      "UserApi",
    ),
    entitlement: createApiFixture<EntitlementApi>(
      { getActivePlan: async () => createApiFixture<Plan>({ free: true }, "Plan") },
      "EntitlementApi",
    ),
  });
  const channel = MemorySignUpDecisionModelChannel.create();
  channel.keys = keys;
  const prompts = MemorySignUpDecisionPromptChannel.create();
  for (const projectId of [SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT, OWN_PROMPT_PROJECT]) {
    const source = { projectId, handle: SIGN_UP_DECISION_PROMPT_HANDLE };
    prompts.publish({ ...source, tag: SIGN_UP_DECISION_PROMPT_TAG, text: PROMPT_TEXT, version: 2 });
  }
  const setup = {
    ...base,
    channels: { ...base.channels, signUpDecisionModel: channel, signUpDecisionPrompt: prompts },
    config: {
      ...base.config,
      isSaas,
      signUp: {
        ...base.config.signUp,
        screening: "watch" as const,
        screeningModel: "off" as const,
        ...signUp,
      },
    },
  };
  await setup.repositories.membership(permissions).createAndAssign({
    userId: ADMIN.id,
    orgId: ORGANIZATION_ID,
    orgName: "Northwind Traders",
    orgSlug: "northwind",
    teamId: "team-1",
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });
  const app = await OrganizationModule.create(setup);
  const eventStore = EventStoreMemory.createForTesting();
  const processStore = InMemoryProcessStore.createForTesting();
  // Commands stage as on the worker's shared queue; `queue.drain` delivers them.
  const queue = new SteppedQueue();
  const runtime = new EventSourcing({
    eventStore,
    processStore,
    queueFactory: (definition) => queue.serve(definition),
  });
  const pipeline = runtime.register(app.signUpScreeningPipeline({ processStore }));
  app.connectSignUpScreening(pipeline.commands);
  const attempts = setup.repositories.signUpAttempts;
  /** The admin's newest screening, and the facts the pipeline recorded for it. */
  const adminScreening = async () => {
    await queue.drain({ rounds: 3 });
    const [state] = await attempts.findLatestForUsers({ userIds: [ADMIN.id] });
    if (!state) return { attempt: null, facts: [] };
    const facts = await eventStore.getEvents({
      aggregateType: SIGN_UP_SCREENING_AGGREGATE_TYPE,
      aggregateId: state.row.screeningId,
      context: { tenantId: createTenantId(PLATFORM_TENANT_ID) },
    });
    return { attempt: state.row, facts };
  };
  return { app, memory, adminScreening, channel, prompts };
}

describe("given an organization whose admin renames it", () => {
  describe("when the name changes", () => {
    /** @scenario "Renaming a company runs the same check" */
    it("screens the new name on the company door, as the admin, and records the fact without it", async () => {
      const { app, adminScreening } = await application();

      await app.updateSettings({ organizationId: ORGANIZATION_ID, name: "acme1003" }, ADMIN);

      const { attempt, facts } = await adminScreening();
      expect(attempt).toMatchObject({ door: "company", companyName: "acme1003", userId: ADMIN.id });
      expect(facts).toEqual([
        expect.objectContaining({
          type: SIGN_UP_SCREENED_EVENT_TYPE,
          data: expect.objectContaining({ door: "company", screeningId: attempt?.screeningId }),
        }),
      ]);
      expect(JSON.stringify(facts)).not.toContain("acme1003");
    });
  });

  describe("when the name stays", () => {
    /** @scenario "Renaming a company runs the same check" */
    it("asks nothing", async () => {
      const { app, adminScreening } = await application();

      await app.updateSettings(
        { organizationId: ORGANIZATION_ID, name: "Northwind Traders", presenceEnabled: true },
        ADMIN,
      );

      await expect(adminScreening()).resolves.toEqual({ attempt: null, facts: [] });
    });
  });

  describe("when the organization does not exist", () => {
    /** @scenario "A rename is still screened when a later step of the settings update fails" */
    it("fails with its own error, after the unread stored name is reported, and screens nothing", async () => {
      const { app, adminScreening } = await application();

      await expect(
        app.updateSettings({ organizationId: "org-missing", name: "acme1003" }, ADMIN),
      ).rejects.toMatchObject({ code: "organization_not_found" });

      await expect(adminScreening()).resolves.toEqual({ attempt: null, facts: [] });
    });
  });

  describe("when switching trace sharing off fails after the rename is stored", () => {
    /** @scenario "A rename is still screened when a later step of the settings update fails" */
    it("still screens the new name and lets the failure reach the caller", async () => {
      const { app, memory, adminScreening } = await application();
      const organization = memory.organizations.get(ORGANIZATION_ID);
      if (!organization) throw new Error("the organization was expected to exist");
      memory.organizations.set(ORGANIZATION_ID, { ...organization, traceSharingEnabled: true });

      // organization_lifecycle is not registered here, so revoking the shared links fails.
      await expect(
        app.updateSettings(
          { organizationId: ORGANIZATION_ID, name: "acme1003", traceSharingEnabled: false },
          ADMIN,
        ),
      ).rejects.toThrow(/organization_lifecycle/);

      const { attempt, facts } = await adminScreening();
      expect(attempt).toMatchObject({ door: "company", companyName: "acme1003" });
      expect(facts).toHaveLength(1);
    });
  });
});

describe("given SIGN_UP_SCREENING_MODEL is unset", () => {
  /** @scenario "SIGN_UP_SCREENING_MODEL has the screening switch's defaults" */
  it("asks the decision model once for a sign-up on LangWatch Cloud", async () => {
    const { app, channel } = await application({
      isSaas: true,
      signUp: { screening: undefined, screeningModel: undefined },
    });

    await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(channel.asked).toHaveLength(1);
  });

  /** @scenario "SIGN_UP_SCREENING_PROMPT_PROJECT names the project the question is read from" */
  it("reads the question from the cloud's own project when the setting is unset", async () => {
    const { app, prompts } = await application({
      isSaas: true,
      signUp: { screening: undefined, screeningModel: undefined },
    });

    await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(prompts.asked).toEqual([
      {
        projectId: "project_000000DSIVAmxwH8cIecM6wy2MRk0",
        handle: "screening/account-question",
        tag: "production",
      },
    ]);
  });

  /** @scenario "SIGN_UP_SCREENING_MODEL has the screening switch's defaults" */
  it("never asks it on a self-hosted installation that screens", async () => {
    const { app, channel } = await application({ signUp: { screeningModel: undefined } });

    const result = await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(result.outcome).toBe("screened");
    expect(channel.asked).toHaveLength(0);
  });
});

describe("given a self-hosted installation that turns the decision model on", () => {
  /** @scenario "SIGN_UP_SCREENING_PROMPT_PROJECT names the project the question is read from" */
  it("keeps the model off without a project holding the question", async () => {
    const { app, channel, prompts } = await application({ signUp: { screeningModel: "watch" } });

    await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(channel.asked).toHaveLength(0);
    expect(prompts.asked).toHaveLength(0);
  });

  /** @scenario "SIGN_UP_SCREENING_PROMPT_PROJECT names the project the question is read from" */
  it("asks the model in the words of the prompt in the project it names", async () => {
    const { app, channel, prompts } = await application({
      signUp: { screeningModel: "watch", screeningPromptProject: OWN_PROMPT_PROJECT },
    });

    await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(prompts.asked.map((source) => source.projectId)).toEqual([OWN_PROMPT_PROJECT]);
    expect(channel.asked).toHaveLength(1);
  });
});

describe("given LangWatch Cloud enforcing the decision model without the sign-up gateway key", () => {
  /** @scenario "Without the sign-up screening gateway key the decision model is off" */
  it("never asks the model, so the score's bands decide", async () => {
    const { app, channel, prompts } = await application({
      isSaas: true,
      signUp: { screeningModel: "enforce" },
      keys: { sign_ups: false, companies: true },
    });

    const result = await app.screenSignUp({ email: "kim.lee@acme.io", door: "email" });

    expect(result.outcome).toBe("screened");
    expect(channel.asked).toHaveLength(0);
    expect(prompts.asked).toHaveLength(0);
  });
});

describe("given the screening gateway keys are checked", () => {
  /** @scenario "The sign-up screening reports whether both gateway keys are set and valid" */
  it("answers each key's state and whether the model is asked for, never a key", async () => {
    const { app, channel } = await application({
      isSaas: true,
      signUp: { screeningModel: "enforce" },
    });
    channel.keyStates = { sign_ups: "valid", companies: "invalid" };

    const check = await app.checkSignUpScreeningGatewayKeys();

    expect(check).toEqual({
      modelRequested: true,
      keys: { signUps: "valid", companies: "invalid" },
    });
  });

  it("says the model is not asked for on a self-hosted installation that never turns it on", async () => {
    const { app, channel } = await application({ keys: { sign_ups: false, companies: false } });
    channel.keyStates = { sign_ups: "not_set", companies: "not_set" };

    await expect(app.checkSignUpScreeningGatewayKeys()).resolves.toEqual({
      modelRequested: false,
      keys: { signUps: "not_set", companies: "not_set" },
    });
  });
});
