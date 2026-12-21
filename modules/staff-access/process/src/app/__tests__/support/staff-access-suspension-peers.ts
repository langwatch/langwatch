/**
 * The real account suspension module, installed over memory stores, as the agent route calls it.
 * Its own peers stand in for the people it suspends: each the one member of their own organization.
 */
import { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { accountSuspensionProcessModule } from "@langwatch/account-suspension-process";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import {
  OrganizationApi,
  type OrganizationRestMemberSummary,
} from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate } from "@langwatch/time";
import { UserApi, type UserProfile } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

const JOINED_AT = Temporal.Instant.from("2026-01-01T00:00:00Z");
const JOINED = toDate(JOINED_AT);
const OWN_ORGANIZATION_PREFIX = "org_own_";

export type SuspensionPeerState = {
  /** People whose account a suspension retired and no lift gave back. */
  deactivated: Set<string>;
  /** People whose membership of their own organization a suspension disabled. */
  disabledMembers: Set<string>;
  /** While set, a lift cannot resume the person's runners, so it stays unfinished. */
  liftStalls: boolean;
  /** Runs once when the module next asks whether a person is an operator: a race with its write. */
  beforeOperatorCheck: (() => Promise<void>) | null;
};

export function suspensionPeerState(): SuspensionPeerState {
  return {
    deactivated: new Set(),
    disabledMembers: new Set(),
    liftStalls: false,
    beforeOperatorCheck: null,
  };
}

/** The one organization a person belongs to, alone. */
export function ownOrganizationOf(userId: string): string {
  return `${OWN_ORGANIZATION_PREFIX}${userId}`;
}

type People = Readonly<{
  /** Whether the person holds the platform-operator grant, as authz answers now. */
  isOperator: (userId: string) => Promise<boolean>;
  withoutEmail: ReadonlySet<string>;
  suspension: SuspensionPeerState;
}>;

/** Boots the module on an api process with its peers answering over `people`, read per call. */
export async function installAccountSuspensions(people: People): Promise<AccountSuspensionApi> {
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: [accountSuspensionProcessModule],
    config: {},
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthApi, instance: authOver(people) }),
      testPeer({ token: UserApi, instance: usersOver(people) }),
      testPeer({ token: OrganizationApi, instance: organizationsOver(people) }),
      testPeer({
        token: ProjectApi,
        instance: createApiFixture<ProjectApi>({
          listIdsByOrganization: async ({ organizationId }) => [`${organizationId}_project`],
        }),
      }),
      testPeer({
        token: ApiKeyApi,
        instance: createApiFixture<ApiKeyApi>({
          revokeForSuspension: async () => ({ revoked: 0 }),
          revokeLegacyProjectKeys: async () => ({ revoked: 0 }),
        }),
      }),
      testPeer({
        token: GatewayApi,
        instance: createApiFixture<GatewayApi>({
          revokeOrganizationVirtualKeys: async () => ({ revoked: 0 }),
          revokeVirtualKeysOfUser: async () => ({ revoked: 0 }),
        }),
      }),
      testPeer({
        token: AutomationApi,
        instance: createApiFixture<AutomationApi>({
          deactivateProjectTriggers: async () => ({ deactivated: 0 }),
        }),
      }),
      testPeer({ token: WorkflowApi, instance: workflowsOver(people) }),
      testPeer({
        token: AuditLogApi,
        instance: createApiFixture<AuditLogApi>({
          record: async () => ({ id: "audit_suspension", occurredAt: 0 }),
        }),
      }),
    ],
  });
  return runtime.service(AccountSuspensionApi);
}

function profileOf({ userId, people }: { userId: string; people: People }): UserProfile {
  return {
    id: userId,
    name: userId,
    email: people.withoutEmail.has(userId) ? null : `${userId}@langwatch.test`,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: JOINED,
    updatedAt: JOINED,
    lastLoginAt: null,
    deactivatedAt: people.suspension.deactivated.has(userId) ? JOINED : null,
  };
}

function authOver(people: People): AuthApi {
  return createApiFixture<AuthApi>({
    deactivateUser: async ({ id }) => {
      people.suspension.deactivated.add(id);
      return profileOf({ userId: id, people });
    },
    hasPasskey: async () => true,
  });
}

function usersOver(people: People): UserApi {
  return createApiFixture<UserApi>({
    findById: async ({ id }) => profileOf({ userId: id, people }),
    isOperator: async ({ userId }) => {
      const race = people.suspension.beforeOperatorCheck;
      people.suspension.beforeOperatorCheck = null;
      await race?.();
      return people.isOperator(userId);
    },
    setSuspensionHold: async () => undefined,
    reactivate: async ({ id }) => {
      people.suspension.deactivated.delete(id);
      return profileOf({ userId: id, people });
    },
  });
}

function memberOf({ userId, people }: { userId: string; people: People }) {
  return {
    userId,
    organizationId: ownOrganizationOf(userId),
    role: "ADMIN",
    disabledAt: people.suspension.disabledMembers.has(userId) ? JOINED_AT : null,
    createdAt: JOINED_AT,
    updatedAt: JOINED_AT,
    user: { id: userId, name: userId, email: profileOf({ userId, people }).email },
  } satisfies OrganizationRestMemberSummary;
}

function organizationsOver(people: People): OrganizationApi {
  const userOf = (organizationId: string) => organizationId.slice(OWN_ORGANIZATION_PREFIX.length);
  return createApiFixture<OrganizationApi>({
    organizationIdsForMember: async ({ userId }) => [ownOrganizationOf(userId)],
    listMembers: async ({ organizationId }) => ({
      members: [memberOf({ userId: userOf(organizationId), people })],
      totalCount: 1,
    }),
    getMember: async ({ userId }) => ({ ...memberOf({ userId, people }), teams: [] }),
    findProvisioningSummary: async (organizationId) => ({
      id: organizationId,
      name: `${userOf(organizationId)}'s organization`,
      slug: organizationId,
      createdAt: JOINED_AT,
    }),
    setMemberDisabled: async ({ userId, disabled }) => {
      if (disabled) people.suspension.disabledMembers.add(userId);
      else people.suspension.disabledMembers.delete(userId);
    },
  });
}

function workflowsOver(people: People): WorkflowApi {
  return createApiFixture<WorkflowApi>({
    listRunningRunners: async () => ({ projectIds: [], configured: true }),
    stopProjectRunners: async () => ({ stopped: 0, configured: true }),
    resumeProjectRunners: async () => {
      if (people.suspension.liftStalls) throw new Error("the workflow runners are unavailable");
      return { resumed: 0, configured: true };
    },
  });
}
