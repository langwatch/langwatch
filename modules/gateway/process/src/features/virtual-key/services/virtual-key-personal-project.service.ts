import {
  type AuthzApi,
  type AuthzPrincipalRef,
  PersonalProjectGatewayKeyOwnerOnlyError,
} from "@langwatch/authz-contract";
import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";

import {
  redirectsVirtualKey,
  type VirtualKeyDestinationChanges,
} from "../../../rules/virtual-key-redirect.rules.ts";
import type { VirtualKeyActor } from "./virtual-key-authorization.service.ts";

type PersonalProjectRule = Pick<AuthzApi, "passesOwnerOnlyRule">;

/**
 * ADR-272: where the calls of a personal project's key go is for its owner to decide, and so for a
 * key scoped to its team; an overseer only looks. Its name, budget, limits and state stay with
 * whoever may update it.
 */
export class VirtualKeyPersonalProjectService {
  static create(authz: PersonalProjectRule): VirtualKeyPersonalProjectService {
    return new VirtualKeyPersonalProjectService(authz);
  }

  private constructor(private readonly authz: PersonalProjectRule) {}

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
    const asker = principalOf(actor);
    const scopes = [
      ...projectIdsOf(existing).map((id) => ({ type: "project", id }) as const),
      ...scopeIdsOf(existing, "TEAM").map((id) => ({ type: "team", id }) as const),
    ];
    const passes = await Promise.all(
      scopes.map((scope) => this.authz.passesOwnerOnlyRule({ asker, scope })),
    );
    if (passes.includes(false)) throw new PersonalProjectGatewayKeyOwnerOnlyError();
  }
}

type NamedPrincipal = Exclude<AuthzPrincipalRef, { type: "anonymous" }>;

function scopeIdsOf({ scopes }: VirtualKeyWithScopes, type: "PROJECT" | "TEAM"): string[] {
  return scopes.flatMap(({ scopeType, scopeId }) => (scopeType === type ? [scopeId] : []));
}

/** Where the key's traces land, and the projects it is scoped to. */
function projectIdsOf(key: VirtualKeyWithScopes): string[] {
  const { traceProjectId } = key;
  return [...new Set([...(traceProjectId ? [traceProjectId] : []), ...scopeIdsOf(key, "PROJECT")])];
}

/** Null for a project's own legacy key, which is nobody, so never the owner. */
function principalOf(actor: VirtualKeyActor): NamedPrincipal | null {
  switch (actor.kind) {
    case "session":
      return actor.session ? { type: "user", id: actor.session.user.id } : null;
    case "cliAccessToken":
      return { type: "user", id: actor.userId };
    case "apiKey":
      return { type: "apiKey", id: actor.apiKeyId };
    case "legacyProjectKey":
      return null;
  }
}
