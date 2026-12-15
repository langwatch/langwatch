import { Button, HStack, Text } from "@langwatch/design-system/primitives";

import { hiddenColumnsLabel } from "../../../../model/dataset-editor-copy.ts";

/** "3 hidden" and Show all, beside the Columns menu while any column is hidden. */
export function HiddenColumnsNote({ count, onShowAll }: { count: number; onShowAll: () => void }) {
  if (count === 0) return null;
  return (
    <HStack gap={1} data-testid="dataset-hidden-columns">
      <Text textStyle="caption" color="fg.muted">
        {hiddenColumnsLabel(count)}
      </Text>
      <Button type="button" size="xs" variant="plain" color="fg" onClick={onShowAll}>
        Show all
      </Button>
    </HStack>
  );
}
