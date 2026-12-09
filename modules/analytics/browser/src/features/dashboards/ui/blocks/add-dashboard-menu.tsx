/**
 * The "+" beside the Coding agents and LLM Ops sidebars' Dashboards heading: New dashboard, where
 * the member may create, and Add existing, which needs only that they may see a board (ADR-003).
 */

import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { LayoutDashboard, ListPlus, Plus } from "lucide-react";
import type { ReactNode } from "react";

export function AddDashboardMenu({
  onNewDashboard,
  onAddExisting,
}: {
  /** Unset where the member may create nowhere, so only Add existing is offered. */
  onNewDashboard: (() => void) | undefined;
  onAddExisting: () => void;
}) {
  return (
    <Box marginLeft="auto" display="flex">
      <Menu.Root>
        <Menu.Trigger asChild>
          <IconButton
            size="2xs"
            variant="ghost"
            minWidth={0}
            boxSize={4}
            color="fg.subtle"
            _hover={{ color: "fg", background: "border/60" }}
            aria-label="Add a dashboard"
            title="Add a dashboard"
          >
            <Plus size={12} aria-hidden />
          </IconButton>
        </Menu.Trigger>
        <Menu.Content minWidth="236px">
          {onNewDashboard && (
            <Choice
              value="new"
              icon={<LayoutDashboard size={14} />}
              title="New dashboard"
              hint="Opens the New dashboard dialog"
              onSelect={onNewDashboard}
            />
          )}
          <Choice
            value="existing"
            icon={<ListPlus size={14} />}
            title="Add existing"
            hint="Pick a dashboard you can see"
            onSelect={onAddExisting}
          />
        </Menu.Content>
      </Menu.Root>
    </Box>
  );
}

function Choice({
  value,
  icon,
  title,
  hint,
  onSelect,
}: {
  value: string;
  icon: ReactNode;
  title: string;
  hint: string;
  onSelect: () => void;
}) {
  return (
    <Menu.Item value={value} onClick={onSelect} paddingY={2}>
      <HStack width="full" gap={2.5} align="start">
        <Box as="span" display="flex" flexShrink={0} paddingTop="2px" color="fg.muted" aria-hidden>
          {icon}
        </Box>
        <VStack as="span" align="start" gap={0}>
          <Text as="span" textStyle="bodySm" fontWeight="medium">
            {title}
          </Text>
          <Text as="span" textStyle="caption" color="fg.muted">
            {hint}
          </Text>
        </VStack>
      </HStack>
    </Menu.Item>
  );
}
