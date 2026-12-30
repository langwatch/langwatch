import type { TrpcRuntimeMembers } from "@langwatch/api/trpc";
/**
 * What a mounted model-provider declaration runs on in a test: the runtime's
 * process members, and a real app over a gateway stub and a probe stub.
 */
import type { AuthzPermission } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  ModelProviderApi,
  ModelProviderCredentialVerdict,
  PrivateEndpointBindingWire,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { mintTestAuthorization, testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import type { UserApi, UserProfile } from "@langwatch/user-contract";

import { createModelProviderTestApp } from "../../app/__tests__/model-provider.fixture.ts";
import type { ModelProviderModule } from "../../app/model-provider.app.ts";
import type {
  CodexDeviceCode,
  CodexPollResult,
} from "../../features/codex/services/codex-account.service.ts";
import type { CodexDeviceIssuer } from "../../features/codex/services/codex-device-sign-in.service.ts";
import { ModelProviderCredentialProbe } from "../../features/credential-probe/services/http-model-provider-credential-probe.service.ts";
import type { ModelCostPreviewSpanReader } from "../../features/model-cost/services/model-cost-preview.service.ts";
import { MemoryModelProviderRepositories } from "../../repositories/memory/memory.model-provider.repositories.ts";
import type { ModelProviderRepositories } from "../../repositories/model-provider.repositories.ts";

/** What a mount reads off the request: who is calling. */
export type ModelProviderTrpcTestContext = { actor: { id: string } };

/** Whether the caller holds one permission on the scope the input named. */
export type ModelProviderTestDecision = (
  permission: AuthzPermission,
  scope: Parameters<AuthzApi["getDecision"]>[0]["scope"],
) => boolean;

export function modelProviderTrpcTestMembers(
  permits: ModelProviderTestDecision = () => true,
): TrpcRuntimeMembers<ModelProviderTrpcTestContext> {
  return {
    identity: { caller: (ctx) => ({ actor: { type: "user", id: ctx.actor.id } }) },
    authorization: {
      forRequest: () => ({
        ...testAuthorizeDefaults,
        getDecision: async ({ permission, scope }) => ({
          permitted: permits(permission, scope),
          organizationRole: null,
        }),
        getProjectAnyDecision: async ({ permissions, projectId }) => ({
          permitted: permissions.some((permission) =>
            permits(permission, { tier: "project", id: projectId }),
          ),
          organizationRole: null,
        }),
        checkScopeLineage: async () => ({ kind: "consistent" }),
        authorization: mintTestAuthorization,
      }),
    },
    denials: {
      membershipDisabled: () => new Error("membership disabled"),
      liteMemberRestricted: () => new Error("lite member"),
    },
    audit: { record: async () => {}, redact: ({ args }) => args, exempt: () => false },
    errors: {
      report: () => {},
      asError: (failure) => (failure instanceof Error ? failure : new Error(String(failure))),
      translate: () => undefined,
    },
  };
}

/** Every probe this test decided, and the verdict each one answers with. */
export class RecordingCredentialProbe extends ModelProviderCredentialProbe {
  readonly probed: { provider: string; customKeys: Record<string, string> }[] = [];
  readonly probedStored: { projectId: string; provider: string }[] = [];
  /** The bound hostnames each probe carried, in call order across both kinds (ADR-203). */
  readonly probedBindings: (readonly PrivateEndpointBindingWire[] | undefined)[] = [];

  static create(verdict: ModelProviderCredentialVerdict): RecordingCredentialProbe {
    return new RecordingCredentialProbe(verdict);
  }

  private constructor(private readonly verdict: ModelProviderCredentialVerdict) {
    super();
  }

  probe({
    privateEndpoints,
    model: _model,
    ...input
  }: {
    provider: string;
    customKeys: Record<string, string>;
    model?: string;
    privateEndpoints?: readonly PrivateEndpointBindingWire[];
  }): Promise<ModelProviderCredentialVerdict> {
    this.probed.push(input);
    this.probedBindings.push(privateEndpoints);

    return Promise.resolve(this.verdict);
  }

  probeStored(input: {
    projectId: string;
    provider: string;
    privateEndpoints?: readonly PrivateEndpointBindingWire[];
  }): Promise<ModelProviderCredentialVerdict> {
    this.probedStored.push({ projectId: input.projectId, provider: input.provider });
    this.probedBindings.push(input.privateEndpoints);

    return Promise.resolve(this.verdict);
  }

  assertEndpointAllowed(): Promise<void> {
    return Promise.resolve();
  }
}

const VERIFIED: ModelProviderCredentialVerdict = { outcome: "verified", valid: true };

/** The device flow as a suite decides it, with no issuer reached. */
export class StubCodexAccounts implements CodexDeviceIssuer {
  static create(poll: CodexPollResult): StubCodexAccounts {
    return new StubCodexAccounts(poll);
  }

  private constructor(private readonly poll: CodexPollResult) {}

  startDeviceSignIn(): Promise<CodexDeviceCode> {
    return Promise.resolve({
      userCode: "ABCD-EFGH",
      deviceAuthId: "device-auth-1",
      verificationUrl: "https://auth.openai.com/codex/device",
      intervalSeconds: 5,
    });
  }

  pollDeviceSignIn(): Promise<CodexPollResult> {
    return Promise.resolve(this.poll);
  }
}

/**
 * The application under test: a real app over the memory repositories, with
 * the operations a suite decided to override. The checks the app runs
 * before a probe leaves are the real ones, since that gate is the whole authorization.
 */
export function mountableModelProviderApp(options: {
  modelProviders?: Partial<ModelProviderApi>;
  spans?: ModelCostPreviewSpanReader;
  probe?: RecordingCredentialProbe;
  permits?: ModelProviderTestDecision;
  /** The device flow this suite decided, or none where it reaches no issuer. */
  codexAccounts?: CodexDeviceIssuer;
}): {
  app: ModelProviderApi;
  probe: RecordingCredentialProbe;
  repositories: ModelProviderRepositories;
} {
  const probe = options.probe ?? RecordingCredentialProbe.create(VERIFIED);
  const permits = options.permits ?? (() => true);
  const repositories = MemoryModelProviderRepositories.create();

  const real = createModelProviderTestApp({
    repositories,
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        passesOwnerOnlyRule: async () => true,
        getDecision: async ({ permission, scope }) => ({
          permitted: permits(permission, scope),
          organizationRole: null,
        }),
        getStanding: async () => ({ person: true, organization: true }),
      }),
      users: createApiFixture<UserApi>({
        findById: async ({ id }: { id: string }) => codexStarterProfile(id),
      }),
    },
    infrastructure: {
      credentialProbe: probe,
      ...(options.spans ? { spans: options.spans } : {}),
      ...(options.codexAccounts ? { codexAccounts: options.codexAccounts } : {}),
    },
  });

  return { app: { ...forwarded(real), ...options.modelProviders }, probe, repositories };
}

/** The signed-in person, whose confirmed email the stub's approving account carries. */
function codexStarterProfile(id: string): UserProfile {
  return {
    id,
    name: null,
    email: "person@example.com",
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

/** Every operation of the real app, bound to it so its private state travels. */
function forwarded(app: ModelProviderModule): ModelProviderApi {
  return {
    estimateCost: (...args) => app.estimateCost(...args),
    countUsage: (...args) => app.countUsage(...args),
    countDefaultsByModel: (...args) => app.countDefaultsByModel(...args),
    findOpsFactsForOrganization: (...args) => app.findOpsFactsForOrganization(...args),
    findConnectionFactsForOrganization: (...args) =>
      app.findConnectionFactsForOrganization(...args),
    countEnabledInScopes: (...args) => app.countEnabledInScopes(...args),
    countInOrganization: (...args) => app.countInOrganization(...args),
    findEnabledProviderKeysInScopes: (...args) => app.findEnabledProviderKeysInScopes(...args),
    getCustomKeys: (...args) => app.getCustomKeys(...args),
    getGatewayCustomKeys: (...args) => app.getGatewayCustomKeys(...args),
    getGatewayKeysEpoch: (...args) => app.getGatewayKeysEpoch(...args),
    platformProviderChain: (...args) => app.platformProviderChain(...args),
    listForProject: (...args) => app.listForProject(...args),
    findAllAccessibleForProject: (...args) => app.findAllAccessibleForProject(...args),
    listForOrganization: (...args) => app.listForOrganization(...args),
    getForProject: (...args) => app.getForProject(...args),
    findProviderForProject: (...args) => app.findProviderForProject(...args),
    findRowServingModel: (...args) => app.findRowServingModel(...args),
    getExecutionProviders: (...args) => app.getExecutionProviders(...args),
    listForProjectWithServedModels: (...args) => app.listForProjectWithServedModels(...args),
    prepareExecution: (...args) => app.prepareExecution(...args),
    prepareLangevalsExecution: (...args) => app.prepareLangevalsExecution(...args),
    prepareEvaluatorModelEnv: (...args) => app.prepareEvaluatorModelEnv(...args),
    assertEvaluatorModelEnabled: (...args) => app.assertEvaluatorModelEnabled(...args),
    generateStructured: (...args) => app.generateStructured(...args),
    generateText: (...args) => app.generateText(...args),
    judgeStructured: (input) => app.judgeStructured(input),
    embedTexts: (input) => app.embedTexts(input),
    runPlaygroundCompletion: (...args) => app.runPlaygroundCompletion(...args),
    upsert: (...args) => app.upsert(...args),
    upsertUnattributed: (...args) => app.upsertUnattributed(...args),
    createUnattributed: (...args) => app.createUnattributed(...args),
    delete: (...args) => app.delete(...args),
    validateApiKey: (...args) => app.validateApiKey(...args),
    validateStoredKey: (...args) => app.validateStoredKey(...args),
    startCodexDeviceSignIn: (...args) => app.startCodexDeviceSignIn(...args),
    completeCodexDeviceSignIn: (...args) => app.completeCodexDeviceSignIn(...args),
    testConnection: (...args) => app.testConnection(...args),
    getCodexStatus: (...args) => app.getCodexStatus(...args),
    refreshCodexForGateway: (...args) => app.refreshCodexForGateway(...args),
    isManagedProvider: (...args) => app.isManagedProvider(...args),
    getDefaultSnapshot: (...args) => app.getDefaultSnapshot(...args),
    getDefaultSnapshotUnattributed: (...args) => app.getDefaultSnapshotUnattributed(...args),
    getInheritedValues: (...args) => app.getInheritedValues(...args),
    findResolvedDefault: (...args) => app.findResolvedDefault(...args),
    resolveModelForFeature: (...args) => app.resolveModelForFeature(...args),
    findAlternateModel: (...args) => app.findAlternateModel(...args),
    setDefault: (...args) => app.setDefault(...args),
    saveDefaultConfig: (...args) => app.saveDefaultConfig(...args),
    assertApiKeyMayWriteDefaultScopes: (...args) => app.assertApiKeyMayWriteDefaultScopes(...args),
    findDefaultConfig: (...args) => app.findDefaultConfig(...args),
    deleteDefaultConfig: (...args) => app.deleteDefaultConfig(...args),
    listCosts: (...args) => app.listCosts(...args),
    listCostsWithCatalogue: (...args) => app.listCostsWithCatalogue(...args),
    findModelLimits: (...args) => app.findModelLimits(...args),
    previewCostRuleMatchingSpans: (...args) => app.previewCostRuleMatchingSpans(...args),
    upsertCost: (...args) => app.upsertCost(...args),
    deleteCost: (...args) => app.deleteCost(...args),
    translate: (...args) => app.translate(...args),
    applyCodexCodingDefaults: (...args) => app.applyCodexCodingDefaults(...args),
    resolveDecisionModel: (...args) => app.resolveDecisionModel(...args),
    listDecisionModelsForProject: (...args) => app.listDecisionModelsForProject(...args),
    listDecisionModelsForScopes: (...args) => app.listDecisionModelsForScopes(...args),
    privateEndpointBindingsForOrganization: (...args) =>
      app.privateEndpointBindingsForOrganization(...args),
    privateEndpointBindingsForProject: (...args) => app.privateEndpointBindingsForProject(...args),
    privateEndpointsHeadersForProject: (...args) => app.privateEndpointsHeadersForProject(...args),
    listPrivateEndpointsForOrganization: (...args) =>
      app.listPrivateEndpointsForOrganization(...args),
    bindPrivateEndpointHostname: (...args) => app.bindPrivateEndpointHostname(...args),
    rebindPrivateEndpointHostname: (...args) => app.rebindPrivateEndpointHostname(...args),
    unbindPrivateEndpointHostname: (...args) => app.unbindPrivateEndpointHostname(...args),
    listPrivateEndpointsForStaff: (...args) => app.listPrivateEndpointsForStaff(...args),
    registerPrivateEndpoint: (...args) => app.registerPrivateEndpoint(...args),
    updatePrivateEndpoint: (...args) => app.updatePrivateEndpoint(...args),
    removePrivateEndpoint: (...args) => app.removePrivateEndpoint(...args),
  };
}
