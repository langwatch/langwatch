import { isPathUnder } from "./products.ts";

interface PersonalTeamFields {
  isPersonal?: boolean | null;
  ownerUserId?: string | null;
}

export function isOwnPersonalTeam(team: PersonalTeamFields, userId: string | undefined): boolean {
  return !!team.isPersonal && !!userId && team.ownerUserId === userId;
}

/**
 * Whether a personal project is open at its own address, as the admin's "Viewing as" banner
 * reads it.
 */
export function isPersonalProjectAt({
  team,
  projectSlug,
  pathname,
}: {
  team: PersonalTeamFields | undefined;
  projectSlug: string | undefined;
  pathname: string;
}): boolean {
  return !!team?.isPersonal && !!projectSlug && isPathUnder({ pathname, base: `/${projectSlug}` });
}

/** Whether that personal project is a colleague's: an admin viewing it by link, not its owner. */
export function isColleaguesPersonalProjectAt({
  team,
  projectSlug,
  pathname,
  userId,
}: {
  team: PersonalTeamFields | undefined;
  projectSlug: string | undefined;
  pathname: string;
  userId: string | undefined;
}): boolean {
  return (
    !!team &&
    isPersonalProjectAt({ team, projectSlug, pathname }) &&
    !isOwnPersonalTeam(team, userId)
  );
}
