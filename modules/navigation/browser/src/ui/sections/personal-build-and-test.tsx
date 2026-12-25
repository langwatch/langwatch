/**
 * "Build and test" in Coding agents: the pages of the reader's personal project, for where the
 * project picker leaves that project out.
 * Spec: modules/navigation/specs/product-switcher-navigation.feature
 */

import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { usePersonalProject } from "../../behavior/use-personal-workspace.ts";
import { useHasOrganizationLibrary } from "../../behavior/use-product-home.ts";
import { useWorkflowsEntry } from "../../behavior/use-workflows-entry.ts";
import { featureIcons } from "../../model/feature-icons.ts";
import { isExperimentsActivePath } from "../../model/navigation-active-state.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import { projectNavItems, toProjectRoutePattern } from "../../model/project-nav-items.ts";
import { PageMenuLink, SimulationsEntry } from "./main-menu.tsx";
import { SidebarSection } from "./sidebar-section.tsx";

/** The section, once the organization's Dashboards is known to be on; nothing is read before. */
export function PersonalBuildAndTest({ showExpanded }: { showExpanded: boolean }) {
  const hasOrganizationLibrary = useHasOrganizationLibrary();
  const project = usePersonalProject();
  if (!hasOrganizationLibrary || !project) return null;
  return <BuildAndTestSection project={project} showExpanded={showExpanded} />;
}

function BuildAndTestSection({
  project,
  showExpanded,
}: {
  project: { id: string; slug: string };
  showExpanded: boolean;
}) {
  const host = useNavigationHost();
  const agentTesting = host.featureFlag(FrontendFlags.release_ui_agent_testing_v2_enabled);
  // Every address the app links to that draws this sidebar has the personal project in view, so
  // the page's own rights are the ones held there.
  const hasWorkflows = useWorkflowsEntry({
    projectId: project.id,
    isWithheld: !host.hasPermission("workflows:view"),
  });
  // The one permission both the agents and the evaluators page ask for.
  const canViewEvaluations = host.hasPermission("evaluations:view");

  const pathname = toProjectRoutePattern({
    pathname: host.pathname(),
    projectSlug: project.slug,
  });
  const pages = (
    [
      {
        key: "prompts",
        isListed: host.hasPermission("prompts:view"),
        isActive: pathname.includes("/prompts"),
      },
      {
        key: "agents",
        isListed: canViewEvaluations,
        isActive: pathname.includes("/agents"),
      },
      {
        key: "workflows",
        isListed: hasWorkflows,
        isActive: pathname.includes("/workflows"),
      },
      {
        key: "evaluators",
        isListed: canViewEvaluations,
        isActive: pathname.includes("/evaluators"),
      },
      {
        key: "experiments",
        isListed: host.hasPermission("experiments:view"),
        isActive: isExperimentsActivePath(pathname),
      },
    ] as const
  ).filter((page) => page.isListed);
  const hasSimulations = host.hasPermission("scenarios:view") && !agentTesting.isLoading;
  if (pages.length === 0 && !hasSimulations) return null;

  return (
    <SidebarSection id="personal-build-and-test" label="Build and test" showExpanded={showExpanded}>
      {pages.map(({ key, isActive }) => (
        <PageMenuLink
          key={key}
          path={projectNavItems[key].path}
          icon={featureIcons[key].icon}
          label={projectNavItems[key].title}
          project={project}
          isActive={isActive}
          showLabel={showExpanded}
        />
      ))}
      {hasSimulations && (
        <SimulationsEntry project={project} pathname={pathname} showExpanded={showExpanded} />
      )}
    </SidebarSection>
  );
}
