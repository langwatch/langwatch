import { Skeleton } from "@langwatch/design-system/primitives";
import {
  SectionNavigationRail,
  type SectionNavigationLink,
} from "@langwatch/design-system/section-navigation-frame";
/**
 * The gallery's left rail: Your evaluators when the project has any, All templates, then each use
 * case and Security, each entry with its icon and how many it lists.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  BarChart3,
  Code,
  Database,
  Landmark,
  LayoutGrid,
  ListChecks,
  MessageCircle,
  Phone,
  ShieldCheck,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import type {
  GallerySection,
  GallerySectionEntry,
} from "../../model/online-evaluation-templates.ts";

const SECTION_ICONS: Readonly<Record<GallerySection, LucideIcon>> = {
  evaluators: ListChecks,
  all: LayoutGrid,
  support: MessageCircle,
  voice: Phone,
  knowledge: Database,
  copilot: BarChart3,
  financial: Landmark,
  workflow: Workflow,
  coding: Code,
  sales: Users,
  security: ShieldCheck,
};

/** How many templates an entry lists: a placeholder until they are read, nothing if they cannot. */
function countBadgeOf({ section, count }: GallerySectionEntry): ReactNode {
  if (count === "unread") return undefined;
  if (count !== "loading") return count;
  return (
    <Skeleton
      as="span"
      display="block"
      width="16px"
      height="10px"
      borderRadius="sm"
      background="fg.subtle/30"
      data-testid={`template-count-loading-${section}`}
    />
  );
}

function sectionHrefOf({ base, section }: { base: string; section: GallerySection }): string {
  return section === "all" ? base : `${base}?use=${section}`;
}

export function TemplateSectionRail({
  base,
  entries,
  section,
  onPick,
  search,
}: {
  /** The gallery's address; each entry links to it with its use case. */
  base: string;
  entries: readonly GallerySectionEntry[];
  section: GallerySection;
  onPick: (section: GallerySection) => void;
  /** The search over what the rail lists, at its top. */
  search: ReactNode;
}) {
  const linkOf = (entry: GallerySectionEntry): SectionNavigationLink => {
    const Icon = SECTION_ICONS[entry.section];
    return {
      label: entry.label,
      href: sectionHrefOf({ base, section: entry.section }),
      icon: <Icon size={16} aria-hidden />,
      badge: countBadgeOf(entry),
      testId: `template-section-${entry.section}`,
    };
  };
  const isWhole = ({ section: named }: GallerySectionEntry) =>
    named === "all" || named === "evaluators";
  const bySectionHref = new Map(
    entries.map((entry) => [sectionHrefOf({ base, section: entry.section }), entry.section]),
  );
  return (
    <SectionNavigationRail
      label="Templates"
      showTitle={false}
      size="lg"
      showIcons
      top={search}
      links={entries.filter(isWhole).map(linkOf)}
      groups={[
        {
          label: "Your use case",
          links: entries.filter((entry) => !isWhole(entry)).map(linkOf),
        },
      ]}
      activeHref={sectionHrefOf({ base, section })}
      onNavigate={(href) => onPick(bySectionHref.get(href) ?? "all")}
    />
  );
}
