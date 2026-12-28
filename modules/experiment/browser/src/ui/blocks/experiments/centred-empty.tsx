import { EmptyValue } from "@langwatch/design-system/empty-value";
import { Flex } from "@langwatch/design-system/primitives";

/** The list's one empty mark: the design system's dash, centred in its cell, read as `label`. */
export function CentredEmpty({ label }: { label: string }) {
  return (
    <Flex justify="center" width="full" data-centred-empty="">
      <EmptyValue label={label} />
    </Flex>
  );
}
