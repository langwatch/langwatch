/**
 * The organization's Dashboards sidebar, under "All dashboards": the boards made there, which
 * belong to no product and are listed nowhere else (ADR-004), each a link to `/dashboards/<id>`,
 * with its "+". Lent under the name it had when it listed the member's stars.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { AreaDashboardsSection } from "./product-dashboards-section.tsx";

export function SidebarStarsSection() {
  return <AreaDashboardsSection area="dashboards" title="Dashboards" />;
}
