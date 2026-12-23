/** Who may see inside a personal project (ADR-272). */
import { type AuthzPermission, PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants } from "./authz.ts";
import { bindingGrants } from "./matchers.ts";
import { bindingScopeCanGrantPermission, scopeChain, type ScopeChainLink } from "./scope.ts";

const VIEWER_RIGHT_PERMISSIONS = [
  "project:view",
  "analytics:view",
  "cost:view",
  "traces:view",
  "annotations:view",
  "evaluations:view",
  "datasets:view",
  "workflows:view",
  "experiments:view",
  "prompts:view",
  "scenarios:view",
] as const satisfies readonly AuthzPermission[];

/** All that the right to look inside personal projects answers: reading, and nothing else. */
export const PERSONAL_PROJECT_VIEWER_PERMISSIONS: ReadonlySet<string> = new Set(
  VIEWER_RIGHT_PERMISSIONS,
);

const RUNNING_PERMISSIONS = [
  "team:view",
  "team:manage",
  "project:update",
  "project:manage",
  "auditLog:view",
  "virtualKeys:view",
  "virtualKeys:viewOtherPersonal",
  "virtualKeys:rotate",
  "virtualKeys:delete",
  "virtualKeys:update",
  "gatewayBudgets:view",
  "gatewayBudgets:create",
  "gatewayBudgets:update",
  "gatewayBudgets:delete",
  "gatewayBudgets:manage",
  "gatewayUsage:view",
  "traces:create",
  "traces:delete",
] as const satisfies readonly AuthzPermission[];

/**
 * What a grant still confers on another person's personal project: running it, never reading it. A
 * route that asks one of these and answers with content must ask a content permission as well.
 */
export const PERSONAL_PROJECT_KEPT_PERMISSIONS: ReadonlySet<string> = new Set(RUNNING_PERMISSIONS);

/** Whether grants alone decide this permission on a personal project, whoever owns it. */
export function isKeptOnPersonalProject(permission: string): boolean {
  return PERSONAL_PROJECT_KEPT_PERMISSIONS.has(permission) || onlyOrganizationConfers(permission);
}

/** About the organization, not the workspace: no grant on the workspace could stand in for it. */
function onlyOrganizationConfers(permission: string): boolean {
  return !bindingScopeCanGrantPermission({ scopeType: "PROJECT", permission });
}

/** What the operators' settings say for one organization. */
export type PersonalProjectSwitches = Readonly<{
  /** On the sealed list: only an owner on record sees inside, whatever the flag says. */
  isSealed: boolean;
  /** Overseer access is on: admins oversee, grants decide, and the right to look may be used. */
  isOpen: boolean;
}>;

/** A personal project as the rule reads it; null where the records name no owner, or two. */
export type PersonalProject = PersonalProjectSwitches & Readonly<{ ownerUserId: string | null }>;

/**
 * What may let the asker inside. `grant` leaves it to their grants, `direct-grant` to those on the
 * project or its team alone, and `closed` lets nobody in.
 */
export type PersonalProjectAccess = "own" | "right" | "admin" | "grant" | "direct-grant" | "closed";

/** Whose an API key is, who made it, and the key it was made through. */
export type ApiKeyMaking = Readonly<{
  userId: string | null;
  /** Who made it, or whoever else last rotated it: they were given its secret. */
  createdByUserId: string | null;
  lineageApiKeyId: string | null;
  isSystemManaged: boolean;
}>;

/**
 * An API key's own making and that of every key it came from, nearest first. `ancestors` is read
 * only for a key made through another, and left out when the chain cannot be followed to its end.
 */
export type ApiKeyOrigin = ApiKeyMaking &
  Readonly<{ ancestors?: readonly ApiKeyMaking[] | undefined }>;

/** Everything collected about who asks; `keyOrigin` is null for a person or an unknown key. */
export type AuthzAsker = Readonly<{
  grants: CollectedGrants;
  ownerGrants: CollectedGrants | null;
  keyOrigin: ApiKeyOrigin | null;
}>;

/** The Admin role, or `organization:manage` on the organization by any grant, group ones too. */
export function countsAsOrganizationAdmin(grants: CollectedGrants): boolean {
  if (grants.organizationRole === "ADMIN") return true;
  return grants.bindings.some(
    (binding) =>
      binding.scopeType === "ORGANIZATION" &&
      binding.scopeId === grants.organizationId &&
      bindingGrants({ binding, grants, permission: "organization:manage" }),
  );
}

/** An admin, an admin's key, or a key with no user, which only an admin can make. */
export function askerCountsAsAdmin({ grants, ownerGrants, keyOrigin }: AuthzAsker): boolean {
  if (grants.principal.type === "user") return isMemberAndAdmin(grants);
  if (!keyOrigin) return false;
  if (keyOrigin.userId === null) return true;
  return ownerGrants !== null && isMemberAndAdmin(ownerGrants);
}

function isMemberAndAdmin(grants: CollectedGrants): boolean {
  return grants.isOrgMember && countsAsOrganizationAdmin(grants);
}

/**
 * What lets this asker see inside, first match wins. It never confers a key's own permissions, nor
 * an owner's or admin's: their grants still decide. With no `permission` named, a person is judged
 * on holding the right, and a key on carrying everything the right answers.
 */
export function personalProjectAccess({
  personalProject,
  scope,
  asker,
  permission,
}: {
  personalProject: PersonalProject;
  scope: AuthzScopeRef;
  asker: AuthzAsker;
  permission?: string | undefined;
}): PersonalProjectAccess {
  const { ownerUserId, isSealed, isOpen } = personalProject;
  if (ownerUserId !== null && isOwner({ ownerUserId, scope, asker, permission })) return "own";
  if (isSealed) return "closed";
  if (!isOpen) return ownerUserId === null ? "direct-grant" : "closed";
  if (mayLookByRight({ asker, scope, permission })) return "right";
  const isOwnersKey = ownerUserId !== null && asker.keyOrigin?.userId === ownerUserId;
  return isOwnersKey || askerCountsAsAdmin(asker) ? "admin" : "grant";
}

/** The grant that gives a person the right to look inside personal projects. */
export function findViewerRightBinding(grants: CollectedGrants): CollectedBinding | undefined {
  if (!grants.isOrgMember) return undefined;
  return grants.bindings.find(
    (binding) =>
      binding.scopeType === "ORGANIZATION" &&
      binding.scopeId === grants.organizationId &&
      bindingGrants({ binding, grants, permission: PERSONAL_PROJECTS_VIEW_PERMISSION }),
  );
}

/** A key uses its user's right only when that user is on record as the maker of its whole chain. */
function mayLookByRight({
  asker: { grants, ownerGrants, keyOrigin },
  scope,
  permission,
}: {
  asker: AuthzAsker;
  scope: AuthzScopeRef;
  permission: string | undefined;
}): boolean {
  if (permission !== undefined && !PERSONAL_PROJECT_VIEWER_PERMISSIONS.has(permission)) {
    return false;
  }
  if (grants.principal.type === "user") return findViewerRightBinding(grants) !== undefined;
  if (!ownerGrants || !keyOrigin?.userId) return false;
  if (!isMadeByItsUser({ keyOrigin, isUnrecordedTrusted: false })) return false;
  const asked = permission === undefined ? VIEWER_RIGHT_PERMISSIONS : [permission];
  return (
    findViewerRightBinding(ownerGrants) !== undefined &&
    asked.every((each) => holdsOnChain({ grants, chain: scopeChain(scope), permission: each }))
  );
}

function isOwner({
  ownerUserId,
  scope,
  asker: { grants, keyOrigin },
  permission,
}: {
  ownerUserId: string;
  scope: AuthzScopeRef;
  asker: AuthzAsker;
  permission: string | undefined;
}): boolean {
  if (grants.principal.type === "user") return grants.principal.id === ownerUserId;
  if (!keyOrigin) return false;
  if (keyOrigin.userId === null) {
    const here = scopeChain(scope).filter((link) => link.scopeType !== "ORGANIZATION");
    return keyOrigin.isSystemManaged && holdsOnChain({ grants, chain: here, permission });
  }
  return (
    keyOrigin.userId === ownerUserId && isMadeByItsUser({ keyOrigin, isUnrecordedTrusted: true })
  );
}

/**
 * Whether its user made this key and every key it came from: whoever holds one of those can have
 * made this one. A key older than both maker columns names neither; the caller says if it counts.
 */
function isMadeByItsUser({
  keyOrigin,
  isUnrecordedTrusted,
}: {
  keyOrigin: ApiKeyOrigin;
  isUnrecordedTrusted: boolean;
}): boolean {
  const { userId, lineageApiKeyId } = keyOrigin;
  const ancestors = lineageApiKeyId === null ? [] : keyOrigin.ancestors;
  if (userId === null || ancestors === undefined) return false;
  return [keyOrigin, ...ancestors].every((key) => {
    const isUnrecorded = key.createdByUserId === null && key.lineageApiKeyId === null;
    return (
      key.userId === userId &&
      (key.createdByUserId === userId || (isUnrecordedTrusted && isUnrecorded))
    );
  });
}

/** Whether a grant at one of these scopes confers it; with none named, whether any sits there. */
function holdsOnChain({
  grants,
  chain,
  permission,
}: {
  grants: CollectedGrants;
  chain: readonly ScopeChainLink[];
  permission: string | undefined;
}): boolean {
  return grants.bindings.some(
    (binding) =>
      chain.some(
        (link) => link.scopeType === binding.scopeType && link.scopeId === binding.scopeId,
      ) &&
      (permission === undefined || bindingGrants({ binding, grants, permission })),
  );
}
