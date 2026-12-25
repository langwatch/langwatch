/**
 * The one way a product's sidebar opens the full Dashboards page: the heading of its Dashboards
 * section, that section's icon, or a Dashboards row where it has no section (dashboard ADR-004).
 * Spec: modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import {
  type AllDashboardsLink,
  DASHBOARD_HOME_PRODUCTS,
  type DashboardHomeProduct,
  ProductDashboardsToken,
} from "@langwatch/analytics-client";
import { useLent } from "@langwatch/browser-host/lent";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { createContext } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import { isOrganizationDashboardsPath, productById } from "../model/products.ts";
import { dashboardsAreaAt, toProjectRoutePattern } from "../model/project-nav-items.ts";
import { useOrganizationLibrary, useProductHome } from "./use-product-home.ts";
import { useReachableProducts } from "./use-reachable-products.ts";

/** True inside a sidebar whose own Dashboards section is the link, so the row is left out. */
export const DashboardsSectionIsLinkContext = createContext(false);

/** The full page where the product switcher opens it; nothing for a reader who can't reach it. */
export function useDashboardsLink(): AllDashboardsLink | undefined {
  const host = useNavigationHost();
  const { reachableProducts, isLoading } = useReachableProducts();
  const productHome = useProductHome();
  if (isLoading || !reachableProducts.includes("dashboards")) return void 0;
  if (isAggregateProjectKind(host.project()?.kind)) return void 0;
  const href = productHome(productById("dashboards"));
  if (!href) return void 0;
  const pathname = host.pathname();
  const pattern = toProjectRoutePattern({ pathname, projectSlug: host.project()?.slug });
  return {
    href,
    isActive: isOrganizationDashboardsPath(pathname) || dashboardsAreaAt(pattern) !== void 0,
  };
}

/**
 * The product whose own Dashboards section a sidebar draws, if any. Read off what
 * navigation knows, never the section's own load, so the row and the heading never swap.
 */
export function useListedHomeProduct({
  surface,
}: {
  surface: string;
}): DashboardHomeProduct | undefined {
  const { reachableProducts } = useReachableProducts();
  const hasOrganizationArea = useOrganizationLibrary() === true;
  const isLent = useLent(ProductDashboardsToken) !== void 0;
  if (!hasOrganizationArea || !isLent) return void 0;
  if (surface === "llm-ops" && !reachableProducts.includes("dashboards")) return void 0;
  return DASHBOARD_HOME_PRODUCTS.find((product) => product === surface);
}
