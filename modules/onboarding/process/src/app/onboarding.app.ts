import { PermissionDeniedError } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DashboardApi } from "@langwatch/dashboard-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import {
  OnboardingApi,
  onboardingConfig,
  type OnboardingApi as OnboardingApiContract,
  type GuidedOnboardingForProject,
  type GuidedOnboardingState,
  type GuidedOnboardingStateWithInstance,
  type GuidedOnboardingStateWithVariant,
  type IntegrationsCheckStatus,
  type LangyStart,
  type OnboardingCallerInput,
  type OnboardingInitializeOrganizationInput,
  type OnboardingServerConfig,
  type OnboardingSignUpCaller,
  type OrganizationInitialized,
} from "@langwatch/onboarding-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import { ScenarioApi } from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import {
  buildGuidedOnboardingLifecyclePipeline,
  type GuidedOnboardingLifecyclePipeline,
} from "../eventing/guided-onboarding-lifecycle.pipeline.ts";
import { withInstanceFacts } from "../rules/guided-onboarding-instance.rules.ts";
import { GuidedOnboardingService } from "../services/guided-onboarding.service.ts";
import { OnboardingChecksService } from "../services/onboarding-checks.service.ts";
import { OnboardingFoundingService } from "../services/onboarding-founding.service.ts";
import { OnboardingVariantService } from "../services/onboarding-variant.service.ts";
import type { IntegrationsChecksApi } from "../transport/integrations-checks.trpc.ts";

/**
 * Whether the card is offered, as the browser decides: the hosted product only, then the card's
 * flag read for the person (a new organization has no rule yet, so their id and address decide).
 * A key with no user is read as the organization's administrator.
 */
async function isModelsPathOffered(
  {
    featureFlags,
    organizations,
    users,
  }: {
    featureFlags: Pick<FeatureFlagApi, "isEnabled">;
    organizations: Pick<OrganizationApi, "findAdministrators">;
    users: Pick<UserApi, "findById">;
  },
  { organizationId, userId }: { organizationId: string; userId: string | undefined },
  { isSaas }: OnboardingServerConfig,
): Promise<boolean> {
  if (!isSaas) return false;
  const person = userId
    ? { userId, email: (await users.findById({ id: userId }))?.email }
    : (await organizations.findAdministrators({ organizationId }))[0];
  return featureFlags.isEnabled("release_onboarding_models_card", {
    kind: "organization",
    organizationId,
    ...(person ? { userId: person.userId } : {}),
    ...(person?.email ? { userEmail: person.email } : {}),
  });
}

type OnboardingSetup = FeatureSetup<typeof OnboardingModule.dependencies, OnboardingServerConfig>;

export class OnboardingModule implements OnboardingApiContract, IntegrationsChecksApi {
  static readonly contract = OnboardingApi;
  static readonly config = onboardingConfig;
  static readonly dependencies = {
    organizations: OrganizationApi,
    permissions: AuthzApi,
    users: UserApi,
    notifications: NotificationService,
    /** Where an app on this instance points; the gateway owns the address. */
    gateway: GatewayApi,
    /** The project-to-organization hop, and the sign-up's first project. */
    projects: ProjectApi,
    /** The owners the setup checklist asks for each of its figures. */
    workflows: WorkflowApi,
    dashboards: DashboardApi,
    datasets: DatasetApi,
    monitors: MonitorApi,
    scenarios: ScenarioApi,
    modelProviders: ModelProviderApi,
    prompts: PromptApi,
    /** Whether the guide offers LangWatch Models to a person. */
    featureFlags: FeatureFlagApi,
  };

  readonly #guided: GuidedOnboardingService;
  readonly #variants: OnboardingVariantService;
  readonly #checks: OnboardingChecksService;
  readonly #founding: OnboardingFoundingService;
  readonly #permissions: AuthzApi;
  readonly #gateway: Pick<GatewayApi, "getDeploymentAddresses">;
  readonly #organizations: Pick<
    OrganizationApi,
    "initializeOrganization" | "recordIntegrationMethod"
  >;
  readonly #projects: Pick<ProjectApi, "getOrganizationId" | "create">;
  readonly #lifecycle: GuidedOnboardingLifecyclePipeline;
  readonly #senders: { commands?: EventingCommands<GuidedOnboardingLifecyclePipeline> };

  private constructor(parts: {
    guided: GuidedOnboardingService;
    variants: OnboardingVariantService;
    checks: OnboardingChecksService;
    founding: OnboardingFoundingService;
    permissions: AuthzApi;
    gateway: Pick<GatewayApi, "getDeploymentAddresses">;
    organizations: Pick<OrganizationApi, "initializeOrganization" | "recordIntegrationMethod">;
    projects: Pick<ProjectApi, "getOrganizationId" | "create">;
    lifecycle: GuidedOnboardingLifecyclePipeline;
    senders: { commands?: EventingCommands<GuidedOnboardingLifecyclePipeline> };
  }) {
    this.#guided = parts.guided;
    this.#variants = parts.variants;
    this.#checks = parts.checks;
    this.#founding = parts.founding;
    this.#permissions = parts.permissions;
    this.#gateway = parts.gateway;
    this.#organizations = parts.organizations;
    this.#projects = parts.projects;
    this.#lifecycle = parts.lifecycle;
    this.#senders = parts.senders;
  }

  static create(setup: OnboardingSetup): OnboardingModule {
    const lifecycle = buildGuidedOnboardingLifecyclePipeline();
    const senders: { commands?: EventingCommands<GuidedOnboardingLifecyclePipeline> } = {};
    const connected = () => {
      if (!senders.commands) {
        throw new Error("guided_onboarding_lifecycle pipeline senders are not connected yet");
      }
      return senders.commands;
    };
    const guided = GuidedOnboardingService.create({
      organizations: setup.dependencies.organizations,
      announce: async (input) => {
        await connected().recordGuidedOnboarding.send({
          tenantId: input.organizationId,
          occurredAt: nowInstant().epochMilliseconds,
          ...input,
        });
      },
      isModelsPathOffered: (input) => isModelsPathOffered(setup.dependencies, input, setup.config),
    });
    const variants = OnboardingVariantService.create({
      announce: async (input) => {
        await connected().recordOnboardingVariantAssigned.send({
          tenantId: input.organizationId,
          occurredAt: nowInstant().epochMilliseconds,
          ...input,
        });
      },
    });

    const { dependencies } = setup;
    const checks = OnboardingChecksService.create({
      guided,
      peers: {
        projects: dependencies.projects,
        workflows: dependencies.workflows,
        dashboards: dependencies.dashboards,
        datasets: dependencies.datasets,
        monitors: dependencies.monitors,
        scenarios: dependencies.scenarios,
        modelProviders: dependencies.modelProviders,
        prompts: dependencies.prompts,
        permissions: dependencies.permissions,
      },
    });

    return new OnboardingModule({
      guided,
      variants,
      checks,
      founding: OnboardingFoundingService.create({
        peers: {
          organizations: dependencies.organizations,
          users: dependencies.users,
          mail: dependencies.notifications,
        },
      }),
      permissions: setup.dependencies.permissions,
      gateway: setup.dependencies.gateway,
      organizations: setup.dependencies.organizations,
      projects: setup.dependencies.projects,
      lifecycle,
      senders,
    });
  }

  /** The guided lifecycle pipeline this module registers, built once by {@link create}. */
  lifecyclePipeline(): GuidedOnboardingLifecyclePipeline {
    return this.#lifecycle;
  }

  /** Binds the built lifecycle pipeline's own senders. */
  connectLifecycleCommands(commands: EventingCommands<GuidedOnboardingLifecyclePipeline>): void {
    this.#senders.commands = commands;
  }

  async getGuidedState(input: {
    organizationId: string;
    userId: string | null;
  }): Promise<GuidedOnboardingStateWithVariant> {
    await this.authorizeNamedPerson(input.userId, input.organizationId);
    const state = await this.#guided.getStateWithVariant({
      organizationId: input.organizationId,
      userId: input.userId ?? undefined,
    });

    return withInstanceFacts(state, this.#gateway.getDeploymentAddresses());
  }

  async recordPaths(
    input: OnboardingCallerInput & { paths: readonly string[] },
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordPaths(this.actorOf(input), { paths: input.paths });
  }

  async recordProvider(
    input: OnboardingCallerInput & { provider: string; model: string },
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordProvider(this.actorOf(input), {
      provider: input.provider,
      model: input.model,
    });
  }

  async recordProviderSkipped(input: OnboardingCallerInput): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordProviderSkipped(this.actorOf(input));
  }

  async recordProviderPromptDismissed(
    input: OnboardingCallerInput,
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordProviderPromptDismissed(this.actorOf(input));
  }

  async recordVirtualKeyReveal(
    input: OnboardingCallerInput & { name: string; preview: string; revealId: string },
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordVirtualKeyReveal(this.actorOf(input), {
      name: input.name,
      preview: input.preview,
      revealId: input.revealId,
    });
  }

  async recordTour(
    input: OnboardingCallerInput & { status: "completed" | "skipped" | "replayed" },
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.recordTour(this.actorOf(input), { status: input.status });
  }

  async beginPath(
    input: OnboardingCallerInput & { path: string },
  ): Promise<GuidedOnboardingStateWithInstance> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);
    const state = await this.#guided.beginPath(this.actorOf(input), { path: input.path });

    return withInstanceFacts(state, this.#gateway.getDeploymentAddresses());
  }

  async completePath(input: {
    organizationId: string;
    userId: string | null;
    path: string;
  }): Promise<GuidedOnboardingState> {
    await this.authorizeNamedPerson(input.userId, input.organizationId);
    const actor = { organizationId: input.organizationId, userId: input.userId ?? undefined };

    return this.#guided.completePath(actor, { path: input.path });
  }

  async recordLangyStart(input: {
    organizationId: string;
    userId: string | null;
    start: LangyStart;
  }): Promise<GuidedOnboardingState> {
    await this.authorizeNamedPerson(input.userId, input.organizationId);
    const actor = { organizationId: input.organizationId, userId: input.userId ?? undefined };

    return this.#guided.recordLangyStart(actor, { start: input.start });
  }

  async attachConversation(
    input: OnboardingCallerInput & { conversationId: string },
  ): Promise<GuidedOnboardingState> {
    await this.authorizeOrganizationView(input.userId, input.organizationId);

    return this.#guided.attachConversation(this.actorOf(input), {
      conversationId: input.conversationId,
    });
  }

  async initializeOrganization(
    input: OnboardingInitializeOrganizationInput,
    by: OnboardingSignUpCaller,
  ): Promise<OrganizationInitialized> {
    await this.#founding.assertMayFound({ userId: by.id });
    const { onboardingVariant, ...rest } = input;
    const initialized = await this.#organizations.initializeOrganization(
      onboardingVariant === undefined
        ? rest
        : { ...rest, signUpData: { ...rest.signUpData, onboardingVariant } },
      by,
    );
    // The welcome screen sends the variant inside the sign-up data; other callers name it on top.
    const assignedVariant = onboardingVariant ?? rest.signUpData?.onboardingVariant;
    if (assignedVariant) {
      await this.#variants.recordAssigned({
        organizationId: initialized.organizationId,
        userId: by.id,
        variant: assignedVariant,
      });
    }
    // A null slug lands the coding-agent track on its personal portal (ADR-038 v6).
    if (input.primaryIntent === "AGENT_GOVERNANCE") return { ...initialized, projectSlug: null };

    const project = await this.#projects.create(
      {
        organizationId: initialized.organizationId,
        teamId: initialized.teamId,
        // The organization's own team names the project when the customer did not.
        name: input.projectName ?? initialized.teamName,
        language: input.language,
        framework: input.framework,
      },
      { id: by.id },
    );
    return { ...initialized, projectSlug: project.slug };
  }

  recordIntegrationMethod(input: { userId: string; selection: string }): void {
    this.#organizations.recordIntegrationMethod(input);
  }

  async getGuidedStateByProject(input: { projectId: string }): Promise<GuidedOnboardingForProject> {
    const organizationId = await this.#projects.getOrganizationId(input.projectId);
    const { variant, ...state } = await this.#guided.getStateWithVariant({ organizationId });

    return { organizationId, variant, state };
  }

  getCheckStatus(input: { projectId: string }): Promise<IntegrationsCheckStatus> {
    return this.#checks.getCheckStatus(input);
  }

  private actorOf(input: OnboardingCallerInput): { organizationId: string; userId: string } {
    return { organizationId: input.organizationId, userId: input.userId };
  }

  /** A project key bound to no user was already checked by the REST door, as on main. */
  private async authorizeNamedPerson(userId: string | null, organizationId: string): Promise<void> {
    if (userId !== null) await this.authorizeOrganizationView(userId, organizationId);
  }

  private async authorizeOrganizationView(userId: string, organizationId: string): Promise<void> {
    const permitted = await this.#permissions.hasPermission({
      userId,
      permission: "organization:view",
      organizationId,
    });
    if (!permitted) {
      throw new PermissionDeniedError({
        permission: "organization:view",
        scope: { type: "organization", id: organizationId },
        denialReason: "no-membership",
      });
    }
  }
}
