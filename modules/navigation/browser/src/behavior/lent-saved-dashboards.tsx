/** Analytics' Dashboards sections, placed by navigation (§10.1). */

import {
  DashboardsSidebarStarsToken,
  ProductDashboardsToken,
  type ProductDashboardsProps,
} from "@langwatch/analytics-client";
import { Lent } from "@langwatch/browser-host/lent";

/** The organization's Dashboards sidebar's starred boards, under "All dashboards" (ADR-003). */
export function DashboardsSidebarStars() {
  return <Lent of={DashboardsSidebarStarsToken} props={{}} />;
}

/** A product's "Dashboards" section with the organization's area open: its boards and "+". */
export function ProductDashboards(props: ProductDashboardsProps) {
  return <Lent of={ProductDashboardsToken} props={props} />;
}
