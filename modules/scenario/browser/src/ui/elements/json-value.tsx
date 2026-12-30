/**
 * An object or list parameter value: one line of JSON that opens in place into the whole value,
 * foldable and copyable as the hook state reads.
 * @see modules/scenario/specs/run-drawer-parameters.feature
 */

import { Box, Collapsible, Icon, Text } from "@langwatch/design-system/primitives";
import { type JsonParameterValue, parameterValueText } from "@langwatch/scenario-contract";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { JsonCopyBox } from "./json-copy-box.tsx";

/** The JSON stays closed until asked for, so a long list does not push the conversation down. */
export function JsonValue({ name, value }: { name: string; value: JsonParameterValue }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setIsOpen(open)}
      lazyMount
      unmountOnExit
    >
      <Collapsible.Trigger
        display="flex"
        alignItems="center"
        gap={1}
        width="full"
        minWidth={0}
        cursor="pointer"
        textAlign="start"
        aria-label={`${name} as JSON`}
      >
        <Icon
          as={ChevronRight}
          boxSize={3}
          flexShrink={0}
          color="fg.muted"
          transition="transform 120ms ease"
          transform={isOpen ? "rotate(90deg)" : undefined}
        />
        <Text as="span" fontSize="xs" fontFamily="mono" truncate>
          {parameterValueText(value)}
        </Text>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <Box marginTop={1.5}>
          <JsonCopyBox
            value={value}
            label={name}
            copyLabel={`Copy ${name}`}
            testId={`run-parameter-json-${name}`}
          />
        </Box>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
