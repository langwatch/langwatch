/** A section of the evaluation editors, numbered where there is an order to follow. */
import { Box, Circle, HStack, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

export function EditorSection({
  number,
  title,
  actions,
  children,
  testId,
}: {
  number?: number | undefined;
  title: string;
  actions?: ReactNode;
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
      data-testid={testId}
      data-tour={testId}
    >
      <HStack gap={2} minHeight="28px" marginBottom={2}>
        {number !== undefined && (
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
        )}
        <Text as="h2" textStyle="sm" fontWeight="semibold" flex={1}>
          {title}
        </Text>
        {actions}
      </HStack>
      {children}
    </Box>
  );
}
