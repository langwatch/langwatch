/**
 * A board only its project lists (Project, Only me) makes that project the one in view; one with
 * no product does not, its storing project being internal. A personal project is never remembered,
 * so its board at `/dashboards/<id>` moves to that project's address (ADR-003, R4).
 */

import { organizationAreaBoardAt } from "@langwatch/analytics-client";
import { useEffect } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import { openBoardIdAt } from "../model/open-board.ts";
import { isOrganizationDashboardsPath } from "../model/products.ts";

type OwnedBoard = {
  homeProduct: string | null;
  scope: string;
  project: { id: string; slug: string } | null;
};

export function useFollowBoardProject({ board }: { board: OwnedBoard | undefined }): void {
  const host = useNavigationHost();
  const inViewId = host.project()?.id;
  const pathname = host.pathname();
  const owner =
    board && board.homeProduct !== null && board.scope !== "ORGANIZATION" ? board.project : null;
  const atArea = organizationAreaBoardAt(pathname)?.area;
  const isOrganizationAddress = isOrganizationDashboardsPath(pathname) || atArea !== void 0;
  const isProductAddress = atArea !== void 0 && atArea !== "dashboards";
  const team = owner
    ? host.openableTeams().find(({ projects }) => projects.some(({ id }) => id === owner.id))
    : void 0;
  const dashboardId = openBoardIdAt(pathname);
  const ownerId = owner?.id;
  const ownerSlug = owner?.slug;
  const teamId = team?.id;
  const isPersonal = !!team?.isPersonal;
  const personalAddress =
    isPersonal && ownerSlug && dashboardId && !isProductAddress
      ? `/${ownerSlug}/dashboards/${encodeURIComponent(dashboardId)}${host.search()}`
      : void 0;
  useEffect(() => {
    if (!ownerId || !ownerSlug || !teamId || !isOrganizationAddress) return;
    if (personalAddress) {
      host.replace(personalAddress);
      return;
    }
    if (isPersonal || ownerId === inViewId) return;
    host.rememberScope({ teamId, projectSlug: ownerSlug });
  }, [
    host,
    ownerId,
    ownerSlug,
    teamId,
    isOrganizationAddress,
    inViewId,
    personalAddress,
    isPersonal,
  ]);
}
