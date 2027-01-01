import { Box, Skeleton } from "@langwatch/design-system/primitives";
import {
  SectionNavigationRail,
  type SectionNavigationLink,
} from "@langwatch/design-system/section-navigation-frame";
/**
 * The gallery's left rail: All templates, then each use case, Security and Your evaluators, one
 * list, each entry with its own icon and colour and how many it lists.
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

const SECTION_LOOKS: Readonly<Record<GallerySection, { icon: LucideIcon; palette: string }>> = {
  all: { icon: LayoutGrid, palette: "orange" },
  support: { icon: MessageCircle, palette: "blue" },
  voice: { icon: Phone, palette: "green" },
  knowledge: { icon: Database, palette: "purple" },
  copilot: { icon: BarChart3, palette: "cyan" },
  financial: { icon: Landmark, palette: "yellow" },
  workflow: { icon: Workflow, palette: "teal" },
  coding: { icon: Code, palette: "gray" },
  sales: { icon: Users, palette: "pink" },
  security: { icon: ShieldCheck, palette: "red" },
  evaluators: { icon: ListChecks, palette: "orange" },
};

function SectionIcon({ section }: { section: GallerySection }) {
  const { icon: Icon, palette } = SECTION_LOOKS[section];
  return (
    <Box
      colorPalette={palette}
      bg="colorPalette.subtle"
      color="colorPalette.fg"
      borderRadius="md"
      width="28px"
      height="28px"
      display="flex"
      alignItems="center"
      justifyContent="center"
      aria-hidden
    >
      <Icon size={16} />
    </Box>
  );
}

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
  const linkOf = (entry: GallerySectionEntry): SectionNavigationLink => ({
    label: entry.label,
    href: sectionHrefOf({ base, section: entry.section }),
    icon: <SectionIcon section={entry.section} />,
    badge: countBadgeOf(entry),
    testId: `template-section-${entry.section}`,
  });
  const [all, ...rest] = entries;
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
      links={all ? [linkOf(all)] : []}
      groups={[{ label: "Your use case", links: rest.map(linkOf) }]}
      activeHref={sectionHrefOf({ base, section })}
      onNavigate={(href) => onPick(bySectionHref.get(href) ?? "all")}
    />
  );
}
