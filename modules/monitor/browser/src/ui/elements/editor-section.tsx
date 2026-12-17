/**
 * A numbered section of the online evaluation editor. The section being worked on is outlined in
 * orange; the others sit flat.
 */
import { Box, Circle, HStack, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

export function EditorSection({
  number,
  title,
  actions,
  isActive,
  onActivate,
  children,
  testId,
}: {
  number: number;
  title: string;
  actions?: ReactNode;
  isActive: boolean;
  onActivate: () => void;
  children: ReactNode;
  testId: string;
}) {
  return (
    <Box
      as="section"
      aria-label={title}
      paddingX={3}
      paddingTop={2}
      paddingBottom={3}
      borderRadius="lg"
      borderWidth="1px"
      borderColor={isActive ? "orange.solid" : "transparent"}
      outline="4px solid"
      outlineColor={isActive ? "orange.subtle" : "transparent"}
      transition="border-color 0.2s, outline-color 0.2s"
      onFocusCapture={onActivate}
      onPointerDownCapture={onActivate}
      data-active={isActive ? "" : undefined}
      data-testid={testId}
    >
      <HStack gap={2} minHeight="28px" marginBottom={2}>
        <Circle
          size="18px"
          bg="bg.muted"
          color="fg.muted"
          borderWidth="1px"
          borderColor="border"
          textStyle="2xs"
          fontWeight="semibold"
          aria-hidden
        >
          {number}
        </Circle>
        <Text as="h2" textStyle="sm" fontWeight="semibold" flex={1}>
          {title}
        </Text>
        {actions}
      </HStack>
      {children}
    </Box>
  );
}
