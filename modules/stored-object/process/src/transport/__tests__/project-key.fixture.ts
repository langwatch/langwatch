import type { RestResolvedProjectCredential } from "@langwatch/authorization";

export const PROJECT_KEY_ID = "key-1";

/** The key a project door resolves, as it records it for the handler. */
export function projectKeyFor(projectId: string): RestResolvedProjectCredential {
  return {
    type: "apiKey",
    apiKeyId: PROJECT_KEY_ID,
    userId: "user-1",
    organizationId: "org_1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    project: {
      id: projectId,
      name: "Test project",
      slug: "test-project",
      teamId: "team_1",
      organizationId: "org_1",
      isPersonal: false,
      ownerUserId: null,
      kind: "application",
    },
  };
}
