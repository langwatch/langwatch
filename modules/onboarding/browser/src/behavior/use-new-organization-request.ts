/**
 * A member of an organization creating another one from the organization menu.
 * @see specs/features/onboarding/intent-fork.feature
 */
import { useRouter } from "@langwatch/browser-host/use-router";
import { useEffect } from "react";

import type { GuidedOrganization } from "../features/guided-onboarding/behavior/use-guided-organization-create.ts";
import { useOnboardingHost } from "../model/onboarding-host.ts";
import {
  hasOtherOrganization,
  isLandingOnModels,
  isLandingOnNamedProject,
  landingInOrganization,
} from "../model/organization-landing.ts";
import { NEW_ORGANIZATION_PARAM, readNewOrganizationRequest } from "../model/welcome-redirect.ts";
import { api } from "./onboarding-api.ts";

/** Scope graph reads before falling back: the organization is committed, so a miss is a blip. */
const SCOPE_GRAPH_ATTEMPTS = 3;

/**
 * A landing resolves the organization from the remembered selection, which still names the one
 * the member came from; `?org=<slug>` selects the new one first (org-query-param-switch.feature).
 */
export async function selectingNewOrganization({
  landing,
  organizationId,
  fetchScopeGraph,
}: {
  landing: string;
  organizationId: string;
  fetchScopeGraph: () => Promise<readonly { id: string; slug: string }[]>;
}): Promise<string> {
  if (isLandingOnNamedProject(landing)) return landing;
  for (let attempt = 0; attempt < SCOPE_GRAPH_ATTEMPTS; attempt++) {
    const organizations = await fetchScopeGraph().catch(() => []);
    const slug = organizations.find((org) => org.id === organizationId)?.slug;
    if (slug) return landingInOrganization({ landing, slug });
  }
  // The Models page shows money, so it must not open in the remembered organization: the home does.
  if (isLandingOnModels(landing)) return "/";
  // The organization exists either way; the remembered one beats a page with no way out.
  return landing;
}

/** Leaves for `returnTo` as it was asked for, else for `landing` in the organization set up. */
export type LandAfterCreate = (input: {
  landing: string;
  organizationId: string;
  returnTo: string | null;
}) => void;

export function useNewOrganizationRequest({ created }: { created: GuidedOrganization | null }): {
  wantsNewOrganization: boolean;
  /** Asked and nothing created yet; once it exists, its own resume or landing decides. */
  asksForNewOrganizationForm: boolean;
  /** The organization this page created for the request, also after a reload. */
  createdOrganizationId: string | undefined;
  landAfterCreate: LandAfterCreate;
} {
  const host = useOnboardingHost();
  const router = useRouter();
  const utils = api.useUtils();
  const request = readNewOrganizationRequest(router.query[NEW_ORGANIZATION_PARAM]);
  const recordedId = request.createdOrganizationId;

  useEffect(() => {
    // The created organization goes in the address, so a reload resumes it instead of a new form.
    if (!request.wanted || !created || recordedId) return;
    // setQuery takes the whole next query, so the rest of the address is carried over.
    host.setQuery(
      { ...host.route().query, [NEW_ORGANIZATION_PARAM]: created.organizationId },
      { replace: true },
    );
  }, [request.wanted, created, recordedId, host]);

  const landAfterCreate: LandAfterCreate = ({ landing, organizationId, returnTo }) => {
    const { organizations } = host.scope();
    // A first organization is the only one the page can open in, so nothing is asked for it.
    if (returnTo || !(request.wanted || hasOtherOrganization({ organizations, organizationId }))) {
      host.hardRedirect(returnTo ?? landing);
      return;
    }
    const slug = organizations?.find(({ id }) => id === organizationId)?.slug;
    if (slug) {
      host.hardRedirect(landingInOrganization({ landing, slug }));
      return;
    }
    void selectingNewOrganization({
      landing,
      organizationId,
      // A cached graph predates the organization just created, so it is asked again.
      fetchScopeGraph: () => utils.organization.getScopeGraph.fetch({}, { staleTime: 0 }),
    }).then((to) => host.hardRedirect(to));
  };

  const createdOrganizationId = created?.organizationId ?? recordedId;
  return {
    wantsNewOrganization: request.wanted,
    asksForNewOrganizationForm: request.wanted && !createdOrganizationId,
    createdOrganizationId,
    landAfterCreate,
  };
}
