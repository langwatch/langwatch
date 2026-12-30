/**
 * Insights and Dashboards, at the top of every product's menu: right under the product's own
 * first page, Insights then Dashboards, so they sit in the same place in every mode.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { LayoutDashboard } from "lucide-react";

import { InsightsNavCount } from "../../behavior/lent-insights.tsx";
import { useLlmOpsProject } from "../../behavior/use-llm-ops-project-slug.ts";
import { usePersonalProject } from "../../behavior/use-personal-workspace.ts";
import { useProductHome } from "../../behavior/use-product-home.ts";
import { useReachableProducts } from "../../behavior/use-reachable-products.ts";
import { featureIcons } from "../../model/feature-icons.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import {
  isOrganizationDashboardsPath,
  isPathUnder,
  productById,
  type ProductId,
} from "../../model/products.ts";
import { dashboardsAreaAt, toProjectRoutePattern } from "../../model/project-nav-items.ts";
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

/** Dashboards as a menu entry, opening where the product switcher opens it. */
export function DashboardsEntry({ showExpanded }: { showExpanded: boolean }) {
  const host = useNavigationHost();
  const { reachableProducts, isLoading } = useReachableProducts();
  const productHome = useProductHome();
  if (isLoading || !reachableProducts.includes("dashboards")) return null;
  if (isAggregateProjectKind(host.project()?.kind)) return null;
  const href = productHome(productById("dashboards"));
  if (!href) return null;
  const pathname = host.pathname();
  const pattern = toProjectRoutePattern({ pathname, projectSlug: host.project()?.slug });
  return (
    <SideMenuLink
      icon={LayoutDashboard}
      label="Dashboards"
      href={href}
      isActive={isOrganizationDashboardsPath(pathname) || dashboardsAreaAt(pattern) !== void 0}
      showLabel={showExpanded}
    />
  );
}

/** Insights then Dashboards, placed right after a product's first page. */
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
