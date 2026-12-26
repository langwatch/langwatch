/** A sidebar group's heading: its title, or the title as the link to the group's whole page. */
import { HStack, Link, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

import { Tooltip } from "../overlays/tooltip.tsx";
import { isBrowserClick } from "./back-link.tsx";

/** Where a heading leads, and how it reads. */
export type SidebarSectionHeadingLink = {
  href: string;
  /** Says what the page holds, in a tooltip on hover and on keyboard focus. */
  description: string;
  isActive: boolean;
  /** Routes in place; a click the browser keeps (new tab, download) never reaches it. */
  onNavigate: (href: string) => void;
};

/**
 * A sidebar group's title: 12px medium sentence case, at 4.5:1 in both modes. Every sidebar
 * group title uses it, so a group one module lends reads the same as navigation's own.
 */
export function SidebarSectionLabel({ label }: { label: string }) {
  return (
    <Text textStyle="groupLabel" color="nav.fgMuted" whiteSpace="nowrap">
      {label}
    </Text>
  );
}

/** The heading's row: the title, a link where `link` says so, then the group's own control. */
export function SidebarSectionHeading({
  label,
  link,
  children,
}: {
  label: string;
  link?: SidebarSectionHeadingLink | undefined;
  /** The control at the row's right end, a "+". */
  children?: ReactNode;
}) {
  return (
    <HStack width="full" minHeight="28px" paddingX={2} paddingTop={2.5} paddingBottom={0.5} gap={1}>
      {link ? <TitleLink label={label} link={link} /> : <SidebarSectionLabel label={label} />}
      {children}
    </HStack>
  );
}

/** The title as a link: the label's own size, with a hover fill and room to press around it. */
function TitleLink({ label, link }: { label: string; link: SidebarSectionHeadingLink }) {
  const { href, description, isActive, onNavigate } = link;
  return (
    <Tooltip content={description} positioning={{ placement: "right" }}>
      <Link
        href={href}
        variant="plain"
        aria-current={isActive ? "page" : void 0}
        onClick={(event) => {
          if (isBrowserClick(event)) return;
          event.preventDefault();
          onNavigate(href);
        }}
        textStyle="groupLabel"
        whiteSpace="nowrap"
        color={isActive ? "fg" : "nav.fgMuted"}
        // The padding is taken back as margin, so the title sits where a plain one does.
        paddingX="4px"
        marginX="-4px"
        paddingY="4px"
        marginY="-4px"
        borderRadius="md"
        transition="background-color 0.15s ease-out, color 0.15s ease-out"
        _hover={{ color: "fg", background: "nav.bgHover", textDecoration: "none" }}
        _focusVisible={{
          outline: "2px solid",
          outlineColor: "colorPalette.focusRing",
          outlineOffset: "-2px",
        }}
      >
        {label}
      </Link>
    </Tooltip>
  );
}
