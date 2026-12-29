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
import type { ReactNode } from "react";

/** A project-targeted rollout's Dashboards sidebar: the project's boards and its "+". */
export function SavedDashboards(props: SavedDashboardsProps) {
  return <Lent of={SavedDashboardsToken} props={props} />;
}

/** LLM Ops' Dashboards section in a project-targeted rollout: its pinned boards and "+". */
export function StarredDashboards(props: StarredDashboardsProps) {
  return <Lent of={StarredDashboardsToken} props={props} />;
}

/**
 * The Dashboards sidebar's own section, under "All dashboards": the boards that belong to no
 * product. The token keeps the name it had when it listed the member's stars.
 */
export function DashboardsWithoutProduct() {
  return <Lent of={DashboardsSidebarStarsToken} props={{}} />;
}

/**
 * A product's "Dashboards" section with the organization's area open: every board made in it, the
 * first five then "Show all", and its "+". `fallback` stands in while its code loads or won't.
 */
export function ProductDashboards({
  fallback,
  ...props
}: ProductDashboardsProps & { fallback: ReactNode }) {
  return <Lent of={ProductDashboardsToken} props={props} fallback={fallback} />;
}
