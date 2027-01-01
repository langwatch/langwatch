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
        // The pages above give way before the name does.
        <HStack key={href} gap={1.5} minWidth="64px" flexShrink={20}>
          <Text as="span" textStyle="sm" color="fg.muted" truncate>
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
