/**
 * A JSON value in a bordered box: foldable, every string in full, with a copy button in the
 * corner. The run drawer's hook state and its object and list values read the same way.
 */

import { CopyButton } from "@langwatch/design-system/copy-button";
import { JsonValuePreview } from "@langwatch/design-system/json-value-preview";
import { Box } from "@langwatch/design-system/primitives";

/** `label` names the value to the copy button; `copyLabel` is the button's accessible name. */
export function JsonCopyBox({
  value,
  label,
  copyLabel,
  testId,
}: {
  value: unknown;
  label: string;
  copyLabel: string;
  testId: string;
}) {
  return (
    <Box
      data-testid={testId}
      position="relative"
      borderWidth="1px"
      borderColor="border.muted"
      background="bg.panel"
      borderRadius="md"
      paddingY={2}
      paddingLeft={2}
      paddingRight={9}
    >
      <JsonValuePreview data={value} foldable truncateStrings={false} maxHeight="320px" />
      <CopyButton
        value={JSON.stringify(value, null, 2)}
        label={label}
        aria-label={copyLabel}
        size="2xs"
        color="fg.subtle"
        position="absolute"
        top={1.5}
        right={1.5}
      />
    </Box>
  );
}
