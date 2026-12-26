/**
 * A product's own dashboards at the foot of its sidebar, and Dashboards' icon in the same place
 * while the sidebar shows only its icons.
 * Spec: modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { DashboardHomeProduct } from "@langwatch/analytics-client";
import { SidebarSectionHeading } from "@langwatch/design-system/app-shell";
import { Box } from "@langwatch/design-system/primitives";
import { useState } from "react";

import { ProductDashboards } from "../../behavior/lent-saved-dashboards.tsx";
import { useDashboardsLink } from "../../behavior/use-dashboards-link.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import { DashboardsEntry } from "./product-top-entries.tsx";

export function ListedDashboards({
  product,
  showExpanded,
}: {
  product: DashboardHomeProduct;
  showExpanded: boolean;
}) {
  const host = useNavigationHost();
  const allDashboards = useDashboardsLink();
  // The open menu's heading replaces the icon, but never under a reader who tabbed to it.
  const [isIconFocused, setIsIconFocused] = useState(false);
  const showsIcon = !showExpanded || isIconFocused;
  const link = allDashboards && {
    ...allDashboards,
    description: "All dashboards",
    onNavigate: (href: string) => host.navigate(href),
  };
  return (
    <>
      {link && showsIcon && (
        <Box
          width="full"
          // The heading's own space above, so the icon sits where the heading's title comes.
          paddingTop={2.5}
          onFocus={() => setIsIconFocused(true)}
          onBlur={() => setIsIconFocused(false)}
        >
          <DashboardsEntry showExpanded={showExpanded} />
        </Box>
      )}
      {showExpanded && (
        <ProductDashboards
          product={product}
          allDashboards={allDashboards}
          fallback={link && <SidebarSectionHeading label="Dashboards" link={link} />}
        />
      )}
    </>
  );
}
