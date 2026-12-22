import { Box, HStack, Stack, Text, chakra } from "@langwatch/design-system/primitives";
/**
 * The gallery's left rail: All templates, then each use case with Security last, one list, each
 * entry with its own icon and colour and the count of templates under it.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  BarChart3,
  Code,
  Database,
  Landmark,
  LayoutGrid,
  MessageCircle,
  Phone,
  ShieldCheck,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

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
};

const EntryButton = chakra("button");

function RailEntry({
  entry,
  isActive,
  onPick,
}: {
  entry: GallerySectionEntry;
  isActive: boolean;
  onPick: (section: GallerySection) => void;
}) {
  const { icon: Icon, palette } = SECTION_LOOKS[entry.section];
  return (
    <EntryButton
      type="button"
      onClick={() => onPick(entry.section)}
      aria-current={isActive ? "true" : undefined}
      data-testid={`template-section-${entry.section}`}
      display="flex"
      alignItems="center"
      gap={2.5}
      minHeight="40px"
      flexShrink={0}
      paddingX={2}
      paddingY={1.5}
      borderRadius="lg"
      borderWidth="1px"
      borderColor={isActive ? "border" : "transparent"}
      bg={isActive ? "bg.panel" : "transparent"}
      boxShadow={isActive ? "xs" : "none"}
      color={isActive ? "fg" : "fg.muted"}
      fontWeight={isActive ? "medium" : "normal"}
      textAlign="start"
      cursor="pointer"
      transition="background-color 0.15s ease-out, color 0.15s ease-out"
      _hover={{ color: "fg", bg: isActive ? "bg.panel" : "bg.muted" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "orange.focusRing" }}
    >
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
        flexShrink={0}
        aria-hidden
      >
        <Icon size={16} />
      </Box>
      <Text as="span" textStyle="sm" flex={1} minWidth={0} lineHeight="1.3">
        {entry.label}
      </Text>
      <Text as="span" textStyle="xs" color="fg.subtle" fontVariantNumeric="tabular-nums">
        {entry.count}
      </Text>
    </EntryButton>
  );
}

export function TemplateSectionRail({
  entries,
  section,
  onPick,
}: {
  entries: readonly GallerySectionEntry[];
  section: GallerySection;
  onPick: (section: GallerySection) => void;
}) {
  const [all, ...rest] = entries;
  return (
    <Box
      as="nav"
      aria-label="Templates navigation"
      width={{ base: "full", md: "264px" }}
      flexShrink={0}
      bg="bg.subtle"
      borderRightWidth={{ base: 0, md: "1px" }}
      borderBottomWidth={{ base: "1px", md: 0 }}
      borderColor="border"
      overflow="auto"
      paddingX={3}
      paddingY={4}
    >
      <Stack direction={{ base: "row", md: "column" }} gap={1}>
        {all ? <RailEntry entry={all} isActive={section === all.section} onPick={onPick} /> : null}
        <HStack
          display={{ base: "none", md: "flex" }}
          paddingX={2}
          paddingTop={4}
          paddingBottom={1}
        >
          <Text
            textStyle="xs"
            fontWeight="medium"
            color="fg.muted"
            textTransform="uppercase"
            letterSpacing="0.03em"
          >
            Your use case
          </Text>
        </HStack>
        {rest.map((entry) => (
          <RailEntry
            key={entry.section}
            entry={entry}
            isActive={section === entry.section}
            onPick={onPick}
          />
        ))}
      </Stack>
    </Box>
  );
}
