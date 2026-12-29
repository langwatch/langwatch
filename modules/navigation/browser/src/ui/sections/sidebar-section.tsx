import {
  SidebarSectionLabel,
  SidebarSection as SidebarSectionView,
} from "@langwatch/design-system/app-shell";
import type React from "react";

import { useHasOrganizationLibrary } from "../../behavior/use-product-home.ts";
import { useSidebarSectionState } from "../../behavior/use-sidebar-section-state.ts";

type SidebarSectionProps = {
  id: string;
  label: string;
  children: React.ReactNode;
  showExpanded: boolean;
  defaultExpanded?: boolean;
  /** The `data-tour` target the guided tour spotlights: the label and the items together. */
  tourId?: string;
};

/** The design system's sidebar section, open or closed as this person last left it. */
export const SidebarSection = ({
  id,
  label,
  children,
  showExpanded,
  defaultExpanded = true,
  tourId,
}: SidebarSectionProps) => {
  const { isExpanded, toggleSection } = useSidebarSectionState({ id, defaultExpanded });
  // With the organization's Dashboards off the icon column stays as it was.
  const dividesIcons = useHasOrganizationLibrary();

  return (
    <SidebarSectionView
      label={label}
      heading={<SidebarSectionLabel label={label} />}
      isExpanded={isExpanded}
      onToggle={toggleSection}
      showExpanded={showExpanded}
      dividesIcons={dividesIcons}
      tourId={tourId}
    >
      {children}
    </SidebarSectionView>
  );
};
