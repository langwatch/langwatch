/**
 * A fixture parameter's value: one line of JSON that opens in place into the whole value.
 * @see modules/scenario/specs/run-drawer-parameters.feature
 */

import { CopyButton } from "@langwatch/design-system/copy-button";
import { JsonValuePreview } from "@langwatch/design-system/json-value-preview";
import { Box, Collapsible, Icon, Text } from "@langwatch/design-system/primitives";
import { type FixtureValue as Fixture, parameterValueText } from "@langwatch/scenario-contract";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

/** The JSON stays closed until asked for, so a long list does not push the conversation down. */
export function FixtureValue({ name, value }: { name: string; value: Fixture }) {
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
        <Box
          position="relative"
          marginTop={1.5}
          borderWidth="1px"
          borderColor="border.muted"
          background="bg.subtle"
          borderRadius="md"
          paddingY={2}
          paddingLeft={2}
          paddingRight={9}
          data-testid={`run-parameter-json-${name}`}
        >
          <JsonValuePreview data={value} maxHeight="320px" />
          <CopyButton
            value={JSON.stringify(value, null, 2)}
            label={name}
            aria-label={`Copy ${name}`}
            size="2xs"
            color="fg.subtle"
            position="absolute"
            top={1.5}
            right={1.5}
          />
        </Box>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
