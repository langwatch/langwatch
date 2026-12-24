// Looking inside personal projects is set when a role is created and never edited (ADR-272).

import { type AuthzPermission, PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";

import type { AuthzResource as OfferedResource } from "./permission-catalogue.ts";

/** A new role is offered it while overseer access is on; a stored one shows it if it carries it. */
export function withheldResources({
  arePersonalProjectsOpen,
  stored,
}: {
  arePersonalProjectsOpen: boolean;
  /** What the role being edited held when it was opened; undefined for a new role. */
  stored: readonly string[] | undefined;
}): readonly OfferedResource[] {
  const isShown = stored?.includes(PERSONAL_PROJECTS_VIEW_PERMISSION) ?? arePersonalProjectsOpen;
  return isShown ? [] : ["personalProjects"];
}

/** What no edit may take out of the role in hand: the server refuses a save without it. */
export function fixedPermissions({
  stored,
}: {
  /** What the role being edited held when it was opened; undefined for a new role. */
  stored: readonly string[] | undefined;
}): readonly AuthzPermission[] {
  return stored?.includes(PERSONAL_PROJECTS_VIEW_PERMISSION)
    ? [PERSONAL_PROJECTS_VIEW_PERMISSION]
    : [];
}
