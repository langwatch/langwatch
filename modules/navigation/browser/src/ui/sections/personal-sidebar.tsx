/**
 * Personal column entries (usage, traces, sessions, library). PersonalSidebarLinks
 * only; column came from DashboardLayout (deleted). Personal project from host.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { permissionSatisfiedBy } from "@langwatch/authorization";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { navigationApi } from "../../behavior/navigation-api.ts";
import {
  type PersonalWorkspaceFeatures,
  usePersonalProject,
  usePersonalWorkspace,
} from "../../behavior/use-personal-workspace.ts";
import { featureIcons } from "../../model/feature-icons.ts";
import { isOnlineEvaluationsActivePath } from "../../model/navigation-active-state.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import {
  personalConfigureNavItem,
  personalLibraryNavItems,
  personalPullRequestsNavItem,
  personalSessionsNavItem,
  personalTracesNavItem,
  personalUsageNavItem,
} from "../../model/personal-nav-items.ts";
import { isPathUnder } from "../../model/products.ts";
import { projectNavItems } from "../../model/project-nav-items.ts";
import { SideMenuLink } from "../blocks/side-menu-link.tsx";
import { ProductTopEntries } from "./product-top-entries.tsx";

export const PersonalSidebarLinks = function PersonalSidebarLinks({
  showExpanded,
}: {
  showExpanded: boolean;
}) {
  const host = useNavigationHost();
  const pathname = host.pathname();
  const { personalProjectSlug, features } = usePersonalWorkspace();
  const advancedFeaturesEnabled =
    features?.evaluations && features.datasets && features.annotations && features.automations;
  const tracesHref = personalProjectSlug
    ? personalTracesNavItem.hrefFor(personalProjectSlug)
    : null;

  return (
    <>
      <SideMenuLink
        icon={personalUsageNavItem.icon}
        label={personalUsageNavItem.label}
        href={personalUsageNavItem.href}
        isActive={pathname === personalUsageNavItem.href}
        showLabel={showExpanded}
      />
      <ProductTopEntries product="me" showExpanded={showExpanded} />
      {tracesHref && (
        <SideMenuLink
          icon={personalTracesNavItem.icon}
          label={personalTracesNavItem.label}
          href={tracesHref}
          isActive={pathname.includes("/traces")}
          showLabel={showExpanded}
        />
      )}
      <SideMenuLink
        icon={personalSessionsNavItem.icon}
        label={personalSessionsNavItem.label}
        href={personalSessionsNavItem.href}
        isActive={isPathUnder({ pathname, base: personalSessionsNavItem.href })}
        showLabel={showExpanded}
      />
      <SideMenuLink
        icon={personalPullRequestsNavItem.icon}
        label={personalPullRequestsNavItem.label}
        href={personalPullRequestsNavItem.href}
        isActive={isPathUnder({ pathname, base: personalPullRequestsNavItem.href })}
        showLabel={showExpanded}
      />
      <PersonalLibraryLinks
        showExpanded={showExpanded}
        pathname={pathname}
        personalProjectSlug={personalProjectSlug}
        features={features}
      />
      {advancedFeaturesEnabled && <PersonalAgentTestingLink showExpanded={showExpanded} />}
      <SideMenuLink
        icon={personalConfigureNavItem.icon}
        label={personalConfigureNavItem.label}
        href={personalConfigureNavItem.href}
        isActive={isPathUnder({ pathname, base: personalConfigureNavItem.href })}
        showLabel={showExpanded}
      />
    </>
  );
};

function PersonalAgentTestingLink({ showExpanded }: { showExpanded: boolean }) {
  const host = useNavigationHost();
  const organizationId = host.organization()?.id;
  const project = usePersonalProject();
  const release = useFeatureFlag(FrontendFlags.release_ui_agent_testing_v2_enabled, {
    projectId: project?.id,
    organizationId,
    enabled: !!project && !!organizationId,
  });
  const standing = navigationApi.authz.effectivePermissions.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: !!project && release.enabled && !release.isLoading, staleTime: 30_000 },
  );
  const granted = standing.data?.permissions;
  if (!project || !release.enabled || release.isLoading || !granted) return null;
  if (!permissionSatisfiedBy({ granted: new Set(granted), requested: "scenarios:view" }))
    return null;

  const item = projectNavItems.agent_testing;
  const href = item.path.replace("[project]", project.slug);
  return (
    <SideMenuLink
      icon={featureIcons.agent_testing.icon}
      label={item.title}
      href={href}
      isActive={isPathUnder({ pathname: host.pathname(), base: href })}
      showLabel={showExpanded}
    />
  );
}

/**
 * The library entries link to the personal project's own `/[project]/<section>`
 * routes, so they highlight off the current path the way the project column
 * does for project navigation.
 */
function PersonalLibraryLinks({
  showExpanded,
  pathname,
  personalProjectSlug,
  features,
}: {
  showExpanded: boolean;
  pathname: string;
  personalProjectSlug: string | null;
  features: PersonalWorkspaceFeatures | undefined;
}) {
  if (!personalProjectSlug) return null;

  return (
    <>
      {personalLibraryNavItems
        .filter((item) => features?.[item.feature])
        .map((item) => (
          <SideMenuLink
            key={item.feature}
            icon={item.icon}
            label={item.label}
            href={`/${personalProjectSlug}/${item.segment}`}
            isActive={
              item.feature === "evaluations"
                ? isOnlineEvaluationsActivePath(pathname)
                : pathname.includes(`/${item.segment}`)
            }
            showLabel={showExpanded}
          />
        ))}
    </>
  );
}
