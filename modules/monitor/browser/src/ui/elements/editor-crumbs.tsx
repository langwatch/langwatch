import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { MonitorLink } from "./monitor-link.tsx";

/** The pages above an editor, then its own name. */
export function EditorCrumbs({
  links,
  children,
}: {
  links: readonly Readonly<{ href: string; label: string }>[];
  children: ReactNode;
}) {
  return (
    <HStack gap={1.5} minWidth={0} flex={1}>
      {links.map(({ href, label }) => (
        <HStack key={href} gap={1.5} flexShrink={0}>
          <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
            <MonitorLink href={href}>{label}</MonitorLink>
          </Text>
          <Box color="fg.subtle" flexShrink={0}>
            <ChevronRight size={14} aria-hidden />
          </Box>
        </HStack>
      ))}
      {children}
    </HStack>
  );
}
