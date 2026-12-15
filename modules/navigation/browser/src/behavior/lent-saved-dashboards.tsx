/** Analytics' saved dashboards and its Dashboards sections, placed by navigation (§10.1). */

import {
  DashboardsSidebarStarsToken,
  ProductDashboardsToken,
  type ProductDashboardsProps,
  SavedDashboardsToken,
  type SavedDashboardsProps,
  StarredDashboardsToken,
  type StarredDashboardsProps,
} from "@langwatch/analytics-client";
import { Lent } from "@langwatch/browser-host/lent";

/** A project-targeted rollout's Dashboards sidebar: the project's boards and its "+". */
export function SavedDashboards(props: SavedDashboardsProps) {
  return <Lent of={SavedDashboardsToken} props={props} />;
}

/** LLM Ops' Dashboards section in a project-targeted rollout: its pinned boards and "+". */
export function StarredDashboards(props: StarredDashboardsProps) {
  return <Lent of={StarredDashboardsToken} props={props} />;
}

/** The organization's Dashboards sidebar's starred boards, under "All dashboards" (ADR-003). */
export function DashboardsSidebarStars() {
  return <Lent of={DashboardsSidebarStarsToken} props={{}} />;
}

/** A product's "Dashboards" section with the organization's area open: its boards and "+". */
export function ProductDashboards(props: ProductDashboardsProps) {
  return <Lent of={ProductDashboardsToken} props={props} />;
}
