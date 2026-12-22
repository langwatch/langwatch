import { PermissionDeniedError } from "@langwatch/authorization";
import { type AuthzApi } from "@langwatch/authz-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
/**
 * The app authorizes the caller's exact organizationId before every
 * guided-onboarding read and write. Binds the `@integration` scenarios over
 * a memory fixture of `OrganizationApi`, pending its process-side read/write.
 * @see specs/features/onboarding/guided-onboarding-variant.feature
 * @see specs/features/onboarding/intent-fork.feature
 */
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import {
  EMPTY_GUIDED_ONBOARDING_STATE,
  GuidedOnboardingPathUnknownError,
  type GuidedOnboardingRecord,
  type OrganizationInitialized,
} from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import { ProjectNotFoundError, type Project, type ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  RecordGuidedOnboardingCommandData,
  RecordOnboardingVariantAssignedCommandData,
} from "../../eventing/guided-onboarding-lifecycle.events.ts";
import { OnboardingModule } from "../onboarding.app.ts";

const ORGANIZATION_ID = "organization_1";
const USER_ID = "user_1";
const PROJECT_ID = "project_1";
const INITIALIZED: OrganizationInitialized = {
  success: true,
  teamSlug: "acme-team",
  teamName: "ACME",
  teamId: "team_1",
  organizationId: ORGANIZATION_ID,
  projectSlug: "acme-project",
  grantsConfirmed: true,
};
const FIRST_PROJECT: Project = {
  id: PROJECT_ID,
  name: "ACME",
  slug: "acme-project",
  apiKey: "sk-lw-test",
  lwqlKey: "lwql-test",
  teamId: "team_1",
  language: "python",
  framework: "other",
  kind: "application",
  firstMessage: false,
  integrated: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  userLinkTemplate: null,
  traceSharingEnabled: false,
  presenceEnabled: false,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  archivedAt: null,
  isPersonal: false,
  ownerUserId: null,
  personalFeatures: null,
  departmentId: null,
  langyEgressAllowlist: null,
  lastCodingAgentSessionAt: null,
  lastCodingAgentPullRequestAt: null,
};

function buildApp(
  options: {
    permitted?: boolean;
    publicGatewayUrl?: string;
    record?: GuidedOnboardingRecord;
    projectFailure?: Error;
    /** Whom the card's flag is on for; nobody when absent. */
    offersModelsTo?: string;
    /** The hosted product; self-hosted when false. Hosted by default. */
    isSaas?: boolean;
  } = {},
) {
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(
    async (_flag, target) => "userId" in target && target.userId === options.offersModelsTo,
  );
  let record: GuidedOnboardingRecord = options.record ?? {
    state: EMPTY_GUIDED_ONBOARDING_STATE,
    variant: "guided",
  };
  const hasPermission = vi.fn(async () => options.permitted ?? true);
  const readGuidedOnboardingState = vi.fn(async () => record);
  const writeGuidedOnboardingState = vi.fn(async (input: { record: GuidedOnboardingRecord }) => {
    record = input.record;
    return record;
  });
  const initializeOrganization = vi.fn(async () => INITIALIZED);
  const recordIntegrationMethod = vi.fn();
  const createProject = vi.fn(async () => {
    if (options.projectFailure) throw options.projectFailure;
    return FIRST_PROJECT;
  });

  const app = OnboardingModule.create({
    dependencies: {
      permissions: createApiFixture<AuthzApi>({ hasPermission }),
      organizations: createApiFixture<OrganizationApi>({
        readGuidedOnboardingState,
        writeGuidedOnboardingState,
        initializeOrganization,
        recordIntegrationMethod,
        // A first organization: the founding check asks nothing further.
        countMembershipsForUser: async () => 0,
        findAdministrators: async () => [
          { userId: "user_admin", name: "Ada", email: "ada@acme.test" },
        ],
      }),
      gateway: createApiFixture<GatewayApi>({
        getDeploymentAddresses: () => ({
          baseUrl: void 0,
          publicUrl: options.publicGatewayUrl,
          expectedControlPlaneUrl: void 0,
        }),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: async (projectId) => {
          if (projectId !== PROJECT_ID) throw new ProjectNotFoundError();
          return ORGANIZATION_ID;
        },
        create: createProject,
      }),
      workflows: createApiFixture<WorkflowApi>({}),
      dashboards: createApiFixture<DashboardApi>({}),
      datasets: createApiFixture<DatasetApi>({}),
      monitors: createApiFixture<MonitorApi>({}),
      scenarios: createApiFixture<ScenarioApi>({}),
      modelProviders: createApiFixture<ModelProviderApi>({}),
      prompts: createApiFixture<PromptApi>({}),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      users: createApiFixture<UserApi>({
        findById: async ({ id }) => ({ id, email: `${id}@acme.test` }) as UserProfile,
      }),
      notifications: createApiFixture<NotificationService>({}),
    },
    config: { isSaas: options.isSaas ?? true },
    resources: new ResourceScope(),
    // No handle is ever resolved through it in these tests.
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });

  return {
    app,
    isEnabled,
    hasPermission,
    readGuidedOnboardingState,
    writeGuidedOnboardingState,
    initializeOrganization,
    recordIntegrationMethod,
    createProject,
  };
}

describe("OnboardingModule", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /** @scenario "a member of another organization cannot write the guided state" */
  it("refuses a caller without organization:view on the exact organization", async () => {
    const { app, writeGuidedOnboardingState } = buildApp({ permitted: false });

    await expect(
      app.recordPaths({ organizationId: ORGANIZATION_ID, userId: USER_ID, paths: ["llmops"] }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(writeGuidedOnboardingState).not.toHaveBeenCalled();
  });

  /** @scenario "an organization without guided state returns the empty default" */
  it("returns the empty default once authorized", async () => {
    const { app, hasPermission } = buildApp();

    const state = await app.getGuidedState({ organizationId: ORGANIZATION_ID, userId: USER_ID });

    expect(hasPermission).toHaveBeenCalledWith({
      userId: USER_ID,
      permission: "organization:view",
      organizationId: ORGANIZATION_ID,
    });
    expect(state).toMatchObject({ paths: [], donePaths: [], variant: "guided" });
    expect(state.gatewayUrl).toBeUndefined();
  });

  it("reads a key's organization with no user and no person to authorize", async () => {
    const { app, hasPermission } = buildApp();

    const state = await app.getGuidedState({ organizationId: ORGANIZATION_ID, userId: null });

    expect(hasPermission).not.toHaveBeenCalled();
    expect(state).toMatchObject({ paths: [], donePaths: [] });
  });

  /** @scenario "recording paths stores them in pick order and starts the first one" */
  it("stores recorded paths in pick order and starts the first one", async () => {
    const { app } = buildApp();

    const state = await app.recordPaths({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      paths: ["gateway", "llmops"],
    });

    expect(state.paths).toEqual(["gateway", "llmops"]);
    expect(state.currentPath).toBe("gateway");
  });

  it("adds the instance's gateway URL when the deployment declares one", async () => {
    const { app } = buildApp({
      publicGatewayUrl: "https://gw.example.com",
    });

    const state = await app.beginPath({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      path: "llmops",
    });

    expect(state.gatewayUrl).toBe("https://gw.example.com/v1");
  });

  /** @scenario "initializing an organization without a variant leaves the sign-up data unchanged" */
  it("hands the sign-up ceremony to the organization module with its caller", async () => {
    const { app, initializeOrganization } = buildApp();
    const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };
    const input = {
      orgName: "ACME",
      primaryIntent: "LLM_OPS" as const,
      language: "python",
      framework: "other",
    };

    const initialized = await app.initializeOrganization(input, caller);

    expect(initializeOrganization).toHaveBeenCalledWith(input, caller);
    expect(initialized).toEqual(INITIALIZED);
  });

  /** @scenario "initializing an organization records the onboarding variant" */
  it("records the onboarding variant inside the sign-up data, as main did", async () => {
    const { app, initializeOrganization } = buildApp();
    const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };

    await app.initializeOrganization(
      {
        orgName: "ACME",
        signUpData: { terms: true, utmSource: "newsletter" },
        onboardingVariant: "guided",
        language: "other",
        framework: "other",
      },
      caller,
    );

    expect(initializeOrganization).toHaveBeenCalledWith(
      {
        orgName: "ACME",
        signUpData: { terms: true, utmSource: "newsletter", onboardingVariant: "guided" },
        language: "other",
        framework: "other",
      },
      caller,
    );
  });

  /** @scenario "LLMOps signup still creates the default project" */
  it("creates the first project after the organization, named after its team", async () => {
    const { app, createProject } = buildApp();
    const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };

    const initialized = await app.initializeOrganization(
      { orgName: "ACME", primaryIntent: "LLM_OPS", language: "python", framework: "other" },
      caller,
    );

    expect(createProject).toHaveBeenCalledWith(
      {
        organizationId: ORGANIZATION_ID,
        teamId: INITIALIZED.teamId,
        name: INITIALIZED.teamName,
        language: "python",
        framework: "other",
      },
      { id: USER_ID },
    );
    expect(initialized.projectSlug).toBe(FIRST_PROJECT.slug);
  });

  /** @scenario "Governance signup creates organization and team, but no shared project" */
  it("skips the shared project and answers a null project slug", async () => {
    const { app, createProject } = buildApp();
    const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };

    const initialized = await app.initializeOrganization(
      {
        orgName: "ACME",
        primaryIntent: "AGENT_GOVERNANCE",
        projectName: "Acme Project",
        language: "other",
        framework: "other",
      },
      caller,
    );

    expect(createProject).not.toHaveBeenCalled();
    expect(initialized).toMatchObject({ organizationId: ORGANIZATION_ID, projectSlug: null });
  });

  it("refuses with the project's own error once the organization is signed up", async () => {
    const failure = new Error("project store down");
    const { app, initializeOrganization } = buildApp({ projectFailure: failure });
    const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };

    await expect(
      app.initializeOrganization(
        { orgName: "ACME", language: "other", framework: "other" },
        caller,
      ),
    ).rejects.toBe(failure);
    expect(initializeOrganization).toHaveBeenCalledTimes(1);
  });

  it("forwards the picked integration method to the organization module", () => {
    const { app, recordIntegrationMethod } = buildApp();

    app.recordIntegrationMethod({ userId: USER_ID, selection: "via-claude-code" });

    expect(recordIntegrationMethod).toHaveBeenCalledWith({
      userId: USER_ID,
      selection: "via-claude-code",
    });
  });

  describe("given a reaction that reads guided onboarding by project", () => {
    /** @scenario "A failed guided turn reads the organization's guided onboarding by project" */
    it("answers the organization, its variant and its state with no caller to authorize", async () => {
      const { app, hasPermission } = buildApp({
        record: {
          state: { ...EMPTY_GUIDED_ONBOARDING_STATE, conversationId: "langyconv_1" },
          variant: "guided",
        },
      });

      const guided = await app.getGuidedStateByProject({ projectId: PROJECT_ID });

      expect(guided).toMatchObject({
        organizationId: ORGANIZATION_ID,
        variant: "guided",
        state: { conversationId: "langyconv_1" },
      });
      expect(hasPermission).not.toHaveBeenCalled();
    });

    it("refuses a project that is gone with project_not_found", async () => {
      const { app } = buildApp();

      await expect(
        app.getGuidedStateByProject({ projectId: "project_gone" }),
      ).rejects.toMatchObject({ code: "project_not_found" });
    });
  });
});

/** A sender that keeps what it is handed, as the queue would receive it. */
function recordingSender<Payload>(
  sent: Payload[],
  failure?: Error,
): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      if (failure) throw failure;
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

/** Records the guided writes the app sends on the lifecycle pipeline. */
function connectLifecycle(app: OnboardingModule): RecordGuidedOnboardingCommandData[] {
  return connectLifecycleFacts(app).guided;
}

/** Records every fact the app sends on the lifecycle pipeline, by command. */
function connectLifecycleFacts(
  app: OnboardingModule,
  options: { variantFailure?: Error } = {},
): {
  guided: RecordGuidedOnboardingCommandData[];
  variants: RecordOnboardingVariantAssignedCommandData[];
} {
  const guided: RecordGuidedOnboardingCommandData[] = [];
  const variants: RecordOnboardingVariantAssignedCommandData[] = [];
  app.connectLifecycleCommands({
    recordGuidedOnboarding: recordingSender(guided),
    recordOnboardingVariantAssigned: recordingSender(variants, options.variantFailure),
  });
  return { guided, variants };
}

describe("OnboardingModule records the onboarding variant an organization is created with", () => {
  const caller = { id: USER_ID, name: "Ada", email: "ada@acme.com" };

  /** @scenario "initializing an organization records the assigned onboarding variant for the user" */
  it("records the guided variant for the person who created the organization", async () => {
    const { app } = buildApp();
    const { variants } = connectLifecycleFacts(app);

    await app.initializeOrganization(
      { orgName: "ACME", onboardingVariant: "guided", language: "other", framework: "other" },
      caller,
    );

    expect(variants).toEqual([
      expect.objectContaining({
        tenantId: ORGANIZATION_ID,
        organizationId: ORGANIZATION_ID,
        userId: USER_ID,
        variant: "guided",
      }),
    ]);
  });

  /** @scenario "the welcome screen's variant inside the sign-up data is recorded too" */
  it("records the variant the welcome screen sends inside the sign-up data", async () => {
    const { app } = buildApp();
    const { variants } = connectLifecycleFacts(app);

    await app.initializeOrganization(
      {
        orgName: "ACME",
        signUpData: { onboardingVariant: "classic" },
        language: "other",
        framework: "other",
      },
      caller,
    );

    expect(variants).toEqual([expect.objectContaining({ userId: USER_ID, variant: "classic" })]);
  });

  /** @scenario "initializing a coding-agent organization records the assigned onboarding variant too" */
  it("records the classic variant on the coding-agent track, which creates no project", async () => {
    const { app } = buildApp();
    const { variants } = connectLifecycleFacts(app);

    await app.initializeOrganization(
      {
        orgName: "ACME",
        primaryIntent: "AGENT_GOVERNANCE",
        onboardingVariant: "classic",
        language: "other",
        framework: "other",
      },
      caller,
    );

    expect(variants).toEqual([expect.objectContaining({ userId: USER_ID, variant: "classic" })]);
  });

  /** @scenario "initializing an organization without a variant records no variant assignment" */
  it("records nothing for a sign-up outside the experiment", async () => {
    const { app } = buildApp();
    const { variants, guided } = connectLifecycleFacts(app);

    await app.initializeOrganization(
      { orgName: "ACME", language: "other", framework: "other" },
      caller,
    );

    expect(variants).toEqual([]);
    expect(guided).toEqual([]);
  });

  /** @scenario "a variant assignment that cannot be recorded never fails the sign-up" */
  it("still creates the first project when the fact cannot be sent", async () => {
    const { app, createProject } = buildApp();
    connectLifecycleFacts(app, { variantFailure: new Error("queue down") });

    const initialized = await app.initializeOrganization(
      { orgName: "ACME", onboardingVariant: "guided", language: "other", framework: "other" },
      caller,
    );

    expect(createProject).toHaveBeenCalledTimes(1);
    expect(initialized.projectSlug).toBe(FIRST_PROJECT.slug);
  });
});

describe("OnboardingModule records its guided writes for peers", () => {
  /** @scenario "a guided state write through the procedure reaches Customer.io" */
  it("records the picked paths, in order, for the person who picked them", async () => {
    const { app } = buildApp();
    const sent = connectLifecycle(app);

    await app.recordPaths({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      paths: ["gateway", "llmops"],
    });

    expect(sent).toEqual([
      expect.objectContaining({
        tenantId: ORGANIZATION_ID,
        organizationId: ORGANIZATION_ID,
        userId: USER_ID,
        event: "paths_selected",
        previousPaths: [],
        state: expect.objectContaining({ paths: ["gateway", "llmops"] }),
      }),
    ]);
  });

  /** @scenario "a write through a project credential is attributed to the organization admin" */
  it("attributes a write with no user to the organization's admin", async () => {
    const { app } = buildApp();
    const sent = connectLifecycle(app);

    await app.completePath({ organizationId: ORGANIZATION_ID, userId: null, path: "gateway" });

    expect(sent).toEqual([
      expect.objectContaining({ userId: "user_admin", event: "path_completed" }),
    ]);
  });

  /** @scenario "Skip anyway leaves the tour to run" */
  it("records only the provider skip when the provider is skipped", async () => {
    const { app } = buildApp();
    const sent = connectLifecycle(app);

    await app.recordProviderSkipped({ organizationId: ORGANIZATION_ID, userId: USER_ID });

    expect(sent.map((data) => data.event)).toEqual(["provider_skipped"]);
  });

  /** @scenario "putting off the model prompt is recorded" */
  it("records putting off the model prompt without announcing it", async () => {
    const { app } = buildApp();
    const sent = connectLifecycle(app);

    const state = await app.recordProviderPromptDismissed({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
    });

    expect(state.providerPromptDismissedAt).toEqual(expect.any(String));
    expect(sent).toEqual([]);
  });

  it("leaves the conversation and the key reveal off what it records", async () => {
    const { app } = buildApp({
      record: {
        state: {
          paths: [],
          donePaths: [],
          conversationId: "conv_1",
          virtualKeyRevealId: "reveal_1",
        },
        variant: "guided",
      },
    });
    const sent = connectLifecycle(app);

    await app.recordProvider({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      provider: "openai",
      model: "gpt-5",
    });

    expect(sent[0]?.state).toEqual({ paths: [], donePaths: [], provider: "openai" });
  });
});

describe("given the LangWatch Models card", () => {
  const MODELS = { organizationId: ORGANIZATION_ID, path: "models" } as const;

  /** @scenario "the models path is offered by the card's flag, read for the person" */
  it("takes the path from the person the flag is on for, read as the browser reads it", async () => {
    const { app, isEnabled } = buildApp({ offersModelsTo: USER_ID });
    connectLifecycle(app);

    const state = await app.recordPaths({
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      paths: ["models"],
    });

    expect(state.paths).toEqual(["models"]);
    expect(isEnabled).toHaveBeenCalledWith("release_onboarding_models_card", {
      kind: "organization",
      organizationId: ORGANIZATION_ID,
      userId: USER_ID,
      userEmail: `${USER_ID}@acme.test`,
    });
  });

  /** @scenario "the models path is unknown while it is not offered" */
  it("refuses it from a person the flag is off for", async () => {
    const { app, writeGuidedOnboardingState } = buildApp({ offersModelsTo: "someone_else" });

    await expect(app.beginPath({ ...MODELS, userId: USER_ID })).rejects.toBeInstanceOf(
      GuidedOnboardingPathUnknownError,
    );
    expect(writeGuidedOnboardingState).not.toHaveBeenCalled();
  });

  /** @scenario "the models path is unknown on a self-hosted install, whatever the flag says" */
  it("refuses it on a self-hosted install even where the flag is on", async () => {
    const { app, isEnabled, writeGuidedOnboardingState } = buildApp({
      offersModelsTo: USER_ID,
      isSaas: false,
    });

    await expect(
      app.recordPaths({ organizationId: ORGANIZATION_ID, userId: USER_ID, paths: ["models"] }),
    ).rejects.toBeInstanceOf(GuidedOnboardingPathUnknownError);
    expect(isEnabled).not.toHaveBeenCalled();
    expect(writeGuidedOnboardingState).not.toHaveBeenCalled();
  });

  /** @scenario "the models path is offered by the card's flag, read for the person" */
  it("reads a key with no user as the organization's administrator", async () => {
    const offered = buildApp({ offersModelsTo: "user_admin" });
    connectLifecycle(offered.app);
    await expect(offered.app.completePath({ ...MODELS, userId: null })).resolves.toMatchObject({
      donePaths: ["models"],
    });

    const refused = buildApp();
    await expect(refused.app.completePath({ ...MODELS, userId: null })).rejects.toBeInstanceOf(
      GuidedOnboardingPathUnknownError,
    );
  });

  /** @scenario "a stored models path is left out of what is read while it is not offered" */
  it("leaves a stored models path out of the state a person or a key reads", async () => {
    const record: GuidedOnboardingRecord = {
      state: { paths: ["models", "llmops"], donePaths: [] },
      variant: "guided",
    };
    const off = buildApp({ record });
    const on = buildApp({ record, offersModelsTo: USER_ID });
    const read = (app: OnboardingModule, userId: string | null) =>
      app.getGuidedState({ organizationId: ORGANIZATION_ID, userId });

    expect((await read(off.app, USER_ID)).paths).toEqual(["llmops"]);
    expect((await read(off.app, null)).paths).toEqual(["llmops"]);
    expect((await off.app.getGuidedStateByProject({ projectId: PROJECT_ID })).state.paths).toEqual([
      "llmops",
    ]);
    expect((await read(on.app, USER_ID)).paths).toEqual(["models", "llmops"]);
  });
});
