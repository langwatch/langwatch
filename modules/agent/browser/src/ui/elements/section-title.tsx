import { HStack, Text } from "@langwatch/design-system/primitives";

/** A drawer section's title, with an optional one-line hint on its right. */
export function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <HStack justify="space-between" align="baseline" gap={4}>
      <Text fontSize="sm" fontWeight="medium">
        {title}
      </Text>
      {hint && (
        <Text fontSize="xs" color="fg.muted" textAlign="end">
          {hint}
        </Text>
      )}
    </HStack>
  );
}
