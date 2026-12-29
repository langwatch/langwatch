/**
 * Insights, then Dashboards, right under every product's own first page. Where the sidebar lists
 * the product's dashboards, that list opens Dashboards from its foot and the row is left out.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { LayoutDashboard } from "lucide-react";
import { useContext } from "react";

import { InsightsNavCount } from "../../behavior/lent-insights.tsx";
import {
  DashboardsSectionIsLinkContext,
  useDashboardsLink,
} from "../../behavior/use-dashboards-link.ts";
import { useLlmOpsProject } from "../../behavior/use-llm-ops-project-slug.ts";
import { usePersonalProject } from "../../behavior/use-personal-workspace.ts";
import { featureIcons } from "../../model/feature-icons.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import { isPathUnder, type ProductId } from "../../model/products.ts";
import { SideMenuLink } from "../blocks/side-menu-link.tsx";

/**
 * The project whose Insights a product's menu opens: the page's own in LLM Ops, the reader's
 * own in Coding agents, else the project LLM Ops would open.
 */
function useInsightsProject({
  product,
}: {
  product: ProductId;
}): { slug: string; kind?: string } | null {
  const ambient = useNavigationHost().project();
  const personal = usePersonalProject();
  const llmOps = useLlmOpsProject();
  if (product === "llm-ops") return ambient ?? null;
  return product === "me" ? personal : llmOps;
}

/**
 * The one Insights page, the screen LLM Ops opens, under the same rule: `release_insights` on,
 * `analytics:view`, and a project that is not an aggregate. The unread pill counts the page's
 * own project, so it shows only where the entry opens that project.
 */
export function InsightsEntry({
  product,
  showExpanded,
}: {
  product: ProductId;
  showExpanded: boolean;
}) {
  const host = useNavigationHost();
  const project = useInsightsProject({ product });
  const { enabled, isLoading } = host.featureFlag(FrontendFlags.release_insights);
  if (isLoading || !enabled || !host.hasPermission("analytics:view")) return null;
  if (!project || isAggregateProjectKind(project.kind)) return null;
  const href = `/${project.slug}/insights`;
  const isOwnProject = host.project()?.slug === project.slug;
  return (
    <SideMenuLink
      icon={featureIcons.insights.icon}
      label="Insights"
      href={href}
      isActive={isPathUnder({ pathname: host.pathname(), base: href })}
      showLabel={showExpanded}
      rightElement={isOwnProject ? <InsightsNavCount /> : void 0}
    />
  );
}

/** Dashboards as a menu entry, where the sidebar's own section isn't the link already. */
export function DashboardsEntry({ showExpanded }: { showExpanded: boolean }) {
  const link = useDashboardsLink();
  const isSectionTheLink = useContext(DashboardsSectionIsLinkContext);
  if (!link || isSectionTheLink) return null;
  return (
    <SideMenuLink
      icon={LayoutDashboard}
      label="Dashboards"
      href={link.href}
      isActive={link.isActive}
      showLabel={showExpanded}
    />
  );
}

/** Insights then the Dashboards row, placed right after a product's first page. */
export function ProductTopEntries({
  product,
  showExpanded,
}: {
  product: ProductId;
  showExpanded: boolean;
}) {
  return (
    <>
      <InsightsEntry product={product} showExpanded={showExpanded} />
      <DashboardsEntry showExpanded={showExpanded} />
    </>
  );
}
