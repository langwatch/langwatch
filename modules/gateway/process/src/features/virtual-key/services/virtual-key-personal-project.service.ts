import {
  type AuthzApi,
  type AuthzOwnerOnlyInput,
  PersonalProjectGatewayKeyOwnerOnlyError,
} from "@langwatch/authz-contract";
import type { VirtualKeyWithScopes } from "@langwatch/gateway-contract";

import {
  redirectsVirtualKey,
  type VirtualKeyDestinationChanges,
} from "../../../rules/virtual-key-redirect.rules.ts";
import type { VirtualKeyActor } from "./virtual-key-authorization.service.ts";

type PersonalProjectRule = Pick<AuthzApi, "passesOwnerOnlyRule">;
type OwnerOnlyAsker = Pick<AuthzOwnerOnlyInput, "asker">;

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
    const asked = askerOf(actor);
    const scopes = [
      ...projectIdsOf(existing).map((id) => ({ type: "project", id }) as const),
      ...scopeIdsOf(existing, "TEAM").map((id) => ({ type: "team", id }) as const),
    ];
    const passes = await Promise.all(
      scopes.map((scope) => this.authz.passesOwnerOnlyRule({ ...asked, scope })),
    );
    if (passes.includes(false)) throw new PersonalProjectGatewayKeyOwnerOnlyError();
  }
}

function scopeIdsOf({ scopes }: VirtualKeyWithScopes, type: "PROJECT" | "TEAM"): string[] {
  return scopes.flatMap(({ scopeType, scopeId }) => (scopeType === type ? [scopeId] : []));
}

/** Where the key's traces land, and the projects it is scoped to. */
function projectIdsOf(key: VirtualKeyWithScopes): string[] {
  const { traceProjectId } = key;
  return [...new Set([...(traceProjectId ? [traceProjectId] : []), ...scopeIdsOf(key, "PROJECT")])];
}

/** A project's own legacy key asks as nobody, so never as the owner. */
function askerOf(actor: VirtualKeyActor): OwnerOnlyAsker {
  switch (actor.kind) {
    case "session":
      return { asker: actor.session ? { type: "user", id: actor.session.user.id } : null };
    case "cliAccessToken":
      return { asker: { type: "user", id: actor.userId } };
    case "apiKey":
      return { asker: { type: "apiKey", id: actor.apiKeyId } };
    case "legacyProjectKey":
      return { asker: null };
  }
}
