/**
 * @vitest-environment node
 * `langy.teamAccess` on the real tRPC runtime over the real LangyModule and the memory tier: what
 * a team member, a person off the team and a caller refused the project are answered, field by
 * field. Only the peers (authz, projects, users, flags) and the door's decision are the test's.
 * @see modules/langy/specs/langy-panel-trpc.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  createTrpcRuntime,
  bindTrpcMiddlewareContext,
  defineMiddlewareContext,
  TrpcRootDefinition,
} from "@langwatch/api/trpc";
import type { AuthzDeclaredScopeId, AuthzPermission } from "@langwatch/authorization";
import {
  builtinRolePermissions,
  type AuthzAccessBinding,
  type AuthzApi,
} from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { GithubApi } from "@langwatch/github-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OnboardingApi } from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults, trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { memoryWithConversations } from "../../__tests__/support/langy-stored-conversations.ts";
import { LangyModule } from "../../app/langy.app.ts";
import { MemoryLangyChannels } from "../../channels/memory/memory.langy.channels.ts";
import { langyTrpcTransport } from "../langy.trpc.ts";

type TestContext = {
  actor: { id: string };
  person: { name: string | null; email: string | null } | null;
};

const PROJECT_ID = "project_1";
const OTHER_PROJECT_ID = "project_2";
const ORGANIZATION_ID = "org_1";
const MEMBER = "member_1";
const TEAMMATE = "member_2";
const VIEWER = "viewer_1";
const ORIGIN = "https://app.example.test";

/** The process binds the signed-in person by this name; the test answers it the same way. */
const sessionPerson = defineMiddlewareContext(
  "organizationSessionPerson",
  z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
);

/** What each person holds at the project. */
const HELD = new Map<string, AuthzPermission[]>([
  [MEMBER, [...builtinRolePermissions("member")] as AuthzPermission[]],
  [TEAMMATE, [...builtinRolePermissions("admin")] as AuthzPermission[]],
  [VIEWER, [...builtinRolePermissions("viewer")] as AuthzPermission[]],
]);

function face(userId: string) {
  return { userId, name: userId, image: `https://faces.test/${userId}.png` };
}

function binding(userId: string): AuthzAccessBinding {
  return {
    id: `binding-${userId}`,
    organizationId: ORGANIZATION_ID,
    userId,
    groupId: null,
    apiKeyId: null,
    role: "MEMBER",
    customRoleId: null,
    scopeType: "PROJECT",
    scopeId: PROJECT_ID,
    createdAt: new Date(0),
    user: { id: userId, name: userId, email: null, image: face(userId).image },
    group: null,
    apiKey: null,
    customRole: null,
  };
}

/** The real LangyModule over a memory tier holding the project's team conversations. */
async function installedLangy() {
  const repositories = await memoryWithConversations({
    projectId: PROJECT_ID,
    conversations: [
      { ConversationId: "conv_team_old", UserId: TEAMMATE, Visibility: "team", LastActivityAt: 10 },
      {
        ConversationId: "conv_team_latest",
        UserId: MEMBER,
        Visibility: "team",
        LastActivityAt: 50,
      },
      { ConversationId: "conv_private", UserId: MEMBER, LastActivityAt: 90 },
    ],
  });
  const peerAsks: string[] = [];
  return {
    peerAsks,
    app: await LangyModule.create({
      dependencies: {
        presence: createApiFixture<PresenceApi>(),
        featureFlags: createApiFixture<FeatureFlagApi>({
          isEnabled: async (flag) => {
            peerAsks.push(String(flag));
            return true;
          },
        }),
        users: createApiFixture<UserApi>({
          findById: async ({ id }) => ({ id, email: `${id}@shop.test` }) as UserProfile,
        }),
        github: createApiFixture<GithubApi>(),
        gateway: createApiFixture<GatewayApi>(),
        secrets: createApiFixture<SecretApi>(),
        experiments: createApiFixture<ExperimentApi>(),
        agents: createApiFixture<AgentApi>(),
        prompts: createApiFixture<PromptApi>(),
        datasets: createApiFixture<DatasetApi>(),
        workflows: createApiFixture<WorkflowApi>(),
        monitors: createApiFixture<MonitorApi>(),
        evaluators: createApiFixture<EvaluatorApi>(),
        scenarios: createApiFixture<ScenarioApi>(),
        modelProviders: createApiFixture<ModelProviderApi>(),
        apiKeys: createApiFixture<ApiKeyApi>(),
        authz: createApiFixture<AuthzApi>({
          isDemoProject: () => false,
          getScope: async () => ({
            type: "project",
            id: PROJECT_ID,
            teamId: "team_1",
            organizationId: ORGANIZATION_ID,
            kind: "application",
          }),
          effectivePermissions: async ({ principal }) =>
            principal.type === "user" ? (HELD.get(principal.id) ?? []) : [],
          listOrganizationBindings: async () => [...HELD.keys()].map(binding),
        }),
        organizations: createApiFixture<OrganizationApi>(),
        projects: createApiFixture<ProjectApi>({
          getOrganizationId: async () => ORGANIZATION_ID,
          findIdentity: async (id) => ({
            id,
            name: "Shop",
            slug: "shop",
            teamId: "team_1",
            organizationId: ORGANIZATION_ID,
            isPersonal: false,
            ownerUserId: null,
            kind: "application",
          }),
        }),
        plans: createApiFixture<EntitlementApi>(),
        onboarding: createApiFixture<OnboardingApi>(),
        notifications: createApiFixture<NotificationService>(),
        retention: createApiFixture<DataRetentionApi>(),
        storedObjects: createApiFixture<StoredObjectApi>(),
      },
      config: {
        agentUrl: undefined,
        workerCallbackUrl: undefined,
        workerGatewayUrl: undefined,
        mirrorProjectId: undefined,
        gatewayInternalUrl: undefined,
        gatewayPublicUrl: undefined,
        gatewayLegacyUrl: undefined,
        publicBaseUrl: ORIGIN,
      },
      resources: { own: () => void 0, ownService: () => void 0 },
      secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
      repositories,
      channels: MemoryLangyChannels.create(),
    }),
  };
}

/** A caller on the mounted `langy` router; the door grants `langy:view` at PROJECT_ID only. */
async function callerAs(userId: string) {
  const { app, peerAsks } = await installedLangy();
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const holds = ({ permission, scope }: { permission: string; scope: AuthzDeclaredScopeId }) =>
    permission === "langy:view" && scope.tier === "project" && scope.id === PROJECT_ID;
  const caller = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      overrides: {
        authorization: {
          forRequest: () => ({
            ...testAuthorizeDefaults,
            getDecision: async ({ permission, scope }) => ({
              permitted: holds({ permission, scope }),
              organizationRole: null,
            }),
            getProjectAnyDecision: async () => ({ permitted: false, organizationRole: null }),
            checkScopeLineage: async () => ({ kind: "consistent" }),
          }),
        },
      },
    }),
  })
    .mount(langyTrpcTransport, () => app, {
      middlewareContext: [bindTrpcMiddlewareContext(sessionPerson, (ctx) => ctx.person)],
    })
    .createCaller({ actor: { id: userId }, person: { name: userId, email: null } });

  return { caller, peerAsks };
}

describe("given langy.teamAccess on the mounted router", () => {
  describe("when a team member asks in their project", () => {
    it("answers team, every member's face, an uncut list and the latest team conversation", async () => {
      const { caller } = await callerAs(MEMBER);

      const answer = await caller.teamAccess({ projectId: PROJECT_ID });

      expect(answer).toEqual({
        canTeam: true,
        members: [face(MEMBER), face(TEAMMATE)],
        membersTruncated: false,
        latestTeamConversationId: "conv_team_latest",
      });
    });
  });

  describe("when a person off the team asks in the same project", () => {
    it("answers no team, naming nobody and no conversation", async () => {
      const { caller } = await callerAs(VIEWER);

      await expect(caller.teamAccess({ projectId: PROJECT_ID })).resolves.toEqual({
        canTeam: false,
        members: [],
        membersTruncated: false,
        latestTeamConversationId: null,
      });
    });
  });

  describe("when the caller is refused langy:view on the project they name", () => {
    it("refuses as forbidden before the module is asked anything", async () => {
      const { caller, peerAsks } = await callerAs(MEMBER);

      await expect(caller.teamAccess({ projectId: OTHER_PROJECT_ID })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(peerAsks).toEqual([]);
    });
  });
});
