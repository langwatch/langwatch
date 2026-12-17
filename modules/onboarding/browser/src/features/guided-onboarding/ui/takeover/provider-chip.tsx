/** One mark in the provider row: the same chip for a registry provider and for LangWatch. */
import { Box, chakra, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

export function ProviderChip({
  name,
  selected,
  mark,
  disabled = false,
  onSelect,
}: {
  name: string;
  selected: boolean;
  mark: ReactNode;
  /** Held still while something is saving. */
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <chakra.button
      type="button"
      aria-pressed={selected}
      aria-label={name}
      title={name}
      disabled={disabled}
      onClick={onSelect}
      display="flex"
      alignItems="center"
      gap={2}
      borderRadius="12px"
      border="1px solid"
      borderColor={selected ? "fg" : "border"}
      bg={selected ? "bg.panel" : "bg.panel/60"}
      boxShadow={selected ? "0 2px 8px var(--chakra-colors-takeover-lift-soft)" : "none"}
      px={3}
      py={2}
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.6 : 1}
      transition="all 0.15s ease"
      _hover={{ borderColor: selected ? "fg" : "border.emphasized" }}
    >
      <Box w="16px" h="16px" flexShrink={0} css={{ "& > svg": { w: "full", h: "full" } }}>
        {mark}
      </Box>
      <Text textStyle="label" color={selected ? "fg" : "fg.muted"}>
        {name}
      </Text>
    </chakra.button>
  );
}
