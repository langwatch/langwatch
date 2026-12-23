import type { PersonalProject, ResourceGrant } from "@langwatch/authz-contract";

/**
 * The share links that open something in a personal project. While overseer access is off only
 * its owner's own do, and a link with no maker on record counts as nobody's (ADR-272, decision 9).
 */
export function honouredShareLinks({
  resourceGrants,
  personalProject,
}: {
  resourceGrants: readonly ResourceGrant[];
  personalProject: PersonalProject | null;
}): readonly ResourceGrant[] {
  if (!personalProject || personalProject.isOpen) return resourceGrants;
  const { ownerUserId } = personalProject;
  return resourceGrants.filter(
    ({ createdByUserId }) => ownerUserId !== null && createdByUserId === ownerUserId,
  );
}
