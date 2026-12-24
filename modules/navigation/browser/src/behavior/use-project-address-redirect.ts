import { useEffect, useRef } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import { isOrganizationLibraryPath } from "../model/products.ts";
import { projectAddressRedirect, refusedProjectSlug } from "../model/project-address-redirect.ts";
import { useOrganizationDashboardsArea } from "./use-organization-dashboards-area.ts";

/** With the organization's Dashboards read off, `/dashboards` still names a project (ADR-002). */
function useReadsLibraryAsProject(): boolean {
  const host = useNavigationHost();
  const libraryArea = useOrganizationDashboardsArea();
  return libraryArea === "closed" && isOrganizationLibraryPath(host.pathname());
}

/** Where an address naming a reserved word or the placeholder goes, or null. */
export function useProjectAddressDestination(): string | null {
  const host = useNavigationHost();
  const project = host.project();
  const readsLibraryAsProject = useReadsLibraryAsProject();
  // With that read off, `/dashboards` opens the reader's project home, as it did.
  if (readsLibraryAsProject) return project && !host.isLoading() ? `/${project.slug}` : null;
  return projectAddressRedirect({
    projectParam: host.projectParam(),
    projectSlugFromAddress: host.projectSlugFromAddress(),
    project,
    isLoading: host.isLoading(),
    demoProjectSlug: host.deployment().demoProjectSlug,
    pathname: host.pathname(),
    search: host.search(),
  });
}

/** The project the address names that this reader cannot open; the shell refuses it. */
export function useRefusedProjectSlug(): string | undefined {
  const host = useNavigationHost();
  const readsLibraryAsProject = useReadsLibraryAsProject();
  if (readsLibraryAsProject) return void 0;
  return refusedProjectSlug({
    projectSlugFromAddress: host.projectSlugFromAddress(),
    project: host.project(),
    isLoading: host.isLoading(),
    demoProjectSlug: host.deployment().demoProjectSlug,
  });
}

/** Sends a reserved word or the placeholder to the project the workspace resolved. */
export function useProjectAddressRedirect(): void {
  const host = useNavigationHost();
  const destination = useProjectAddressDestination();
  const replaced = useRef<string | null>(null);

  useEffect(() => {
    if (destination === null || replaced.current === destination) return;
    replaced.current = destination;
    host.replace(destination);
  }, [host, destination]);
}
