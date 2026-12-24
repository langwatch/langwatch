import { type AuthzPermission, PermissionDeniedError } from "@langwatch/authorization";
import type { OrganizationSettings } from "@langwatch/organization-contract";
import type { ProjectIdentity } from "@langwatch/project-contract";
import type { SlackApi } from "@langwatch/slack-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemorySlackWebApiChannel } from "../../channels/memory/memory.slack-web-api.channel.ts";
import { MemorySlackRepositories } from "../../repositories/memory/memory.slack.repositories.ts";
import type { SlackConnectionRepository } from "../../repositories/slack-connection.repository.ts";
import { SlackConnectionClaimService } from "../slack-connection-claim.service.ts";
import { SlackConnectionService } from "../slack-connection.service.ts";

export const ORG = "org_1";
export const PROJECT = "project_a";
export const OTHER_PROJECT = "project_b";
export const MANAGER = "user_manager";
export const VIEWER = "user_viewer";
/** An admin of the organization, for whom a personal project is somebody else's. */
export const ADMIN = "user_admin";
/** Holds the right to look inside personal projects, and no permission to change one. */
export const LOOKER = "user_looker";

const projects: Record<string, ProjectIdentity> = {
  [PROJECT]: identity({ id: PROJECT, name: "Alpha" }),
  [OTHER_PROJECT]: identity({ id: OTHER_PROJECT, name: "Beta" }),
};

function identity({ id, name }: { id: string; name: string }): ProjectIdentity {
  return {
    id,
    name,
    slug: id,
    teamId: "team_1",
    organizationId: ORG,
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  };
}

function settings({ organizationId }: { organizationId: string }): OrganizationSettings {
  const at = new Date("2026-09-30T00:00:00Z");
  return {
    id: organizationId,
    name: "Acme",
    slug: "acme",
    supportContact: null,
    presenceEnabled: false,
    traceSharingEnabled: false,
    primaryIntent: null,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3Bucket: null,
    directorySeat: "FULL" as const,
    createdAt: at,
    updatedAt: at,
  };
}

/** The service over memory twins; MANAGER and ADMIN hold every permission, VIEWER and LOOKER none
 *  that changes a connection. In a project `isPersonal` to MANAGER authz lets in nobody else. */
export function composeSlack({
  connections,
  fingerprintKey = "test-key",
  previousFingerprintKey,
  isPersonal = false,
}: {
  isPersonal?: boolean;
  connections?: SlackConnectionRepository;
  fingerprintKey?: string;
  previousFingerprintKey?: string;
} = {}) {
  const memory = MemorySlackRepositories.create();
  const repositories = connections ? { ...memory, connections } : memory;
  const webApi = MemorySlackWebApiChannel.create();
  const service = SlackConnectionService.create({
    connections: repositories.connections,
    claims: repositories.claims,
    projects: {
      listNamesByIds: ({ projectIds }) =>
        Promise.resolve(projectIds.flatMap((id) => (projects[id] ? [projects[id]] : []))),
    },
    organizations: { getSettings: (input) => Promise.resolve(settings(input)) },
    authorization: {
      hasPermission: ({ userId }: { userId: string; permission: AuthzPermission }) =>
        Promise.resolve([MANAGER, ADMIN].includes(userId)),
      authorizeContentPermission: async ({ principal, projectId, permission }) => {
        const isOwner = principal?.type === "user" && principal.id === MANAGER;
        if (!isPersonal || isOwner) return;
        throw new PermissionDeniedError({
          permission,
          scope: { type: "project", id: projectId },
          denialReason: "personal-project-private",
        });
      },
    },
    webApi,
    fingerprintKey,
    previousFingerprintKey,
  });
  const claims = SlackConnectionClaimService.create({
    claims: repositories.claims,
    connections: service,
  });
  return { service, claims, repositories, webApi };
}

/** `SlackApi` over the composed services, as a transport test mounts it. */
export function composeSlackApi() {
  const slack = composeSlack();
  const { service, claims } = slack;
  const api = createApiFixture<SlackApi>({
    listSlackConnections: (input) => service.listSlackConnections(input),
    createSlackConnection: (input) => service.createSlackConnection(input),
    updateSlackConnection: (input) => service.updateSlackConnection(input),
    deleteSlackConnection: (input) => service.deleteSlackConnection(input),
    getUsableSlackConnection: (input) => service.getUsableSlackConnection(input),
    findUsableSlackSecret: (input) => service.findUsableSlackSecret(input),
    findOrCreateSlackConnectionForSecret: (input) =>
      service.findOrCreateSlackConnectionForSecret(input),
    claimConnection: (input) => claims.claimConnection(input),
    releaseConnection: (input) => claims.releaseConnection(input),
    listSlackConnectionClaims: (input) => claims.listSlackConnectionClaims(input),
  });
  return { ...slack, api };
}
