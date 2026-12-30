import type { Authorize } from "@langwatch/api/access";
import type { RestDoor } from "@langwatch/api/rest";
import {
  type Actor,
  type AuthorizationInput,
  type AuthzPermission,
  PermissionDeniedError,
  sealAuthorization,
} from "@langwatch/authorization";
import { nowInstant } from "@langwatch/time";

const TEST_ORGANIZATION_ID = "test-organization";
const TEST_PROOF_LIFETIME_MS = 5 * 60 * 1000;

/** Who a test proof names, as the authorizer would: an internal actor by its code path alone. */
function principalOf(actor: Actor): AuthorizationInput["principal"] {
  switch (actor.type) {
    case "api_key":
      return { type: "apiKey", id: actor.id };
    case "internal":
      return { type: "internal", codePath: actor.codePath };
    case "system":
      return { type: "system", name: actor.name };
    case "user":
      return { type: "user", id: actor.id };
    default: {
      const exhaustive: never = actor;
      return exhaustive;
    }
  }
}

/** The door's proof minter as a test supplies it: one own grant for the asked read. */
export const mintTestAuthorization: NonNullable<Authorize["authorization"]> = async ({
  actor,
  permission,
  projectId,
  purpose,
}) =>
  sealAuthorization({
    actor,
    principal: principalOf(actor),
    scope: { organizationId: TEST_ORGANIZATION_ID },
    grants: [{ projectId, permissions: [permission], via: [], kind: "own" }],
    expiresAt: nowInstant().epochMilliseconds + TEST_PROOF_LIFETIME_MS,
    purpose,
  });

/**
 * The `Authorize` members a test does not ask about, as an ordinary project answers them.
 * Spread first, so the members a test declares win: `{ ...testAuthorizeDefaults, getDecision }`.
 */
export const testAuthorizeDefaults = {
  organizationOf: async () => null,
  getPlatformDecision: async () => ({ permitted: false }),
  projectKindOf: async () => "application",
  authorization: mintTestAuthorization,
  assertSecondFactor: async () => {},
  assertEmailConfirmed: async () => {},
  assertReviewSettled: async () => {},
} satisfies Omit<Authorize, "getDecision" | "getProjectAnyDecision" | "checkScopeLineage">;

/**
 * The authorization a mounted REST router runs on in a test, mirroring
 * trpcTestMembers: the test decides each permission, and a proof-bearing read
 * is handed an own-grant proof for the asked project.
 */
export function restTestAuthorization({
  permits = () => true,
}: {
  permits?: (permission: Parameters<Authorize["getDecision"]>[0]["permission"]) => boolean;
} = {}): Readonly<{ forRequest(): Authorize }> {
  return {
    forRequest: () => ({
      ...testAuthorizeDefaults,
      getDecision: async ({ permission }) => ({
        permitted: permits(permission),
        organizationRole: null,
      }),
      getProjectAnyDecision: async ({ permissions }) => ({
        permitted: permissions.some((permission) => permits(permission)),
        organizationRole: null,
      }),
      checkScopeLineage: async () => ({ kind: "consistent" }),
    }),
  };
}

/**
 * The project door a mounted REST router runs behind in a test. A `credential: "project"` route's
 * permission is asked by the door, not by `restTestAuthorization`, so this door asks every one
 * the route names and refuses the first `permits` denies, as the real project door does.
 */
export function restTestProjectDoor({
  actor,
  projectId,
  permits = () => true,
}: {
  actor: Actor | null;
  projectId: string;
  permits?: (permission: AuthzPermission) => boolean;
}): RestDoor {
  return {
    authenticate: ({ permissions }) => {
      const refused = permissions.find((permission) => !permits(permission));
      if (refused !== undefined) {
        throw new PermissionDeniedError({
          permission: refused,
          scope: { type: "project", id: projectId },
          denialReason: "no-grant",
        });
      }
      return { actor, scope: { tier: "project", id: projectId } };
    },
  };
}
