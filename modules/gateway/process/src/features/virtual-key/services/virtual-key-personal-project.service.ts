import { type AuthzApi, PersonalProjectGatewayKeyOwnerOnlyError } from "@langwatch/authz-contract";
import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";

import {
  redirectsVirtualKey,
  type VirtualKeyDestinationChanges,
} from "../../../rules/virtual-key-redirect.rules.ts";
import type { VirtualKeyActor } from "./virtual-key-authorization.service.ts";

/**
 * ADR-272: where the calls of a closed personal project's key go is for whoever sees inside it to
 * decide. Its name, budget, limits and state stay with whoever may update it.
 */
export class VirtualKeyPersonalProjectService {
  static create(
    authz: Pick<AuthzApi, "findClosedPersonalProjects">,
  ): VirtualKeyPersonalProjectService {
    return new VirtualKeyPersonalProjectService(authz);
  }

  private constructor(private readonly authz: Pick<AuthzApi, "findClosedPersonalProjects">) {}

  async assertMayRedirect({
    actor,
    existing,
    changes,
  }: {
    actor: VirtualKeyActor;
    existing: VirtualKeyWithScopes;
    changes: VirtualKeyDestinationChanges;
  }): Promise<void> {
    if (!redirectsVirtualKey({ existing, changes })) return;
    const projectIds = projectIdsOf(existing);
    if (projectIds.length === 0) return;

    const closed = await this.authz.findClosedPersonalProjects({
      organizationId: existing.organizationId,
      projectIds,
      asker: askerOf(actor),
    });
    if (closed.size > 0) throw new PersonalProjectGatewayKeyOwnerOnlyError();
  }
}

/** Where the key's traces land, and the projects it is scoped to. */
function projectIdsOf({ traceProjectId, scopes }: VirtualKeyWithScopes): string[] {
  const scoped = scopes.flatMap(({ scopeType, scopeId }) =>
    scopeType === "PROJECT" ? [scopeId] : [],
  );
  return [...new Set([...(traceProjectId ? [traceProjectId] : []), ...scoped])];
}

type Asker = Parameters<AuthzApi["findClosedPersonalProjects"]>[0]["asker"];

/** A project's own legacy key is nobody, so never the owner: it asks as the admins do. */
function askerOf(actor: VirtualKeyActor): Asker {
  switch (actor.kind) {
    case "session":
      return actor.session
        ? { type: "user", id: actor.session.user.id }
        : { type: "organizationAdmins" };
    case "cliAccessToken":
      return { type: "user", id: actor.userId };
    case "apiKey":
      return { type: "apiKey", id: actor.apiKeyId };
    case "legacyProjectKey":
      return { type: "organizationAdmins" };
  }
}
