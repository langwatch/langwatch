/**
 * The organization's Dashboards sidebar, under "All dashboards": the boards the member starred
 * (ADR-003, Revisions R3), oldest star first until they drag one, each a link to
 * `/dashboards/<id>` with a star, under the "Dashboards" heading every sidebar has, with its "+".
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { AreaDashboardsSection } from "./product-dashboards-section.tsx";

export function SidebarStarsSection() {
  return (
    <AreaDashboardsSection
      area="dashboards"
      title="Dashboards"
      listLabel="Starred dashboards"
      emptyText="Star a dashboard to keep it here"
    />
  );
}
