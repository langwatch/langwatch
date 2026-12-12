import type { Actor, RestResolvedProjectCredential } from "@langwatch/authorization";

/**
 * What the project door records for a REST call, which the board routes read the key from: a
 * person's own key for a user actor, else a key that names nobody. Its id is `apiKeyId`, else
 * the actor's own for a key actor.
 */
export function projectKeyCredential({
  projectId,
  actor,
  apiKeyId = actor?.type === "api_key" ? actor.id : "key-of-caller",
  isPersonal = false,
  ownerUserId = null,
}: {
  projectId: string;
  actor: Actor | null;
  apiKeyId?: string;
  isPersonal?: boolean;
  ownerUserId?: string | null;
}): Extract<RestResolvedProjectCredential, { type: "apiKey" }> {
  return {
    type: "apiKey",
    apiKeyId,
    userId: actor?.type === "user" ? actor.id : null,
    organizationId: "organization-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    project: {
      id: projectId,
      slug: projectId,
      name: projectId,
      teamId: "team-1",
      organizationId: "organization-1",
      isPersonal,
      ownerUserId,
      kind: "application",
    },
  };
}
