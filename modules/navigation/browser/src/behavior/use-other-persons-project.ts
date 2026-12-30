import type { NavigationTeam } from "@langwatch/navigation-contract";

import { useNavigationHost } from "../model/navigation-host.ts";

export type OtherPersonsProject = Readonly<{
  organizationId: string;
  projectId: string;
  team: NavigationTeam;
}>;

/** Somebody else's personal project, on its own addresses only; null everywhere else. */
export function useOtherPersonsProject(): OtherPersonsProject | null {
  const host = useNavigationHost();
  const organization = host.organization();
  const project = host.project();
  const team = host.team();
  if (!organization || !project || !team?.isPersonal) return null;
  if (team.ownerUserId === host.currentUserId()) return null;
  if (!host.pathname().startsWith(`/${project.slug}`)) return null;
  return { organizationId: organization.id, projectId: project.id, team };
}
