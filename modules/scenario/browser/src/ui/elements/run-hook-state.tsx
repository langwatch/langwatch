/**
 * What a hook returned, read generically (ADR-180): the entities it made as a "Created" list,
 * and the whole value as JSON you can fold and copy.
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { CopyButton } from "@langwatch/design-system/copy-button";
import { FieldInfoTooltip } from "@langwatch/design-system/field-info-tooltip";
import { JsonValuePreview } from "@langwatch/design-system/json-value-preview";
import { Box, chakra, HStack, Icon, Text, VStack } from "@langwatch/design-system/primitives";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";

import type { CreatedEntity } from "../../model/run-hooks.ts";

function BandLabel({ children, info }: { children: ReactNode; info?: string }) {
  return (
    <HStack gap={1} marginBottom={1}>
      <Text textStyle="xs" fontWeight="semibold" color="fg">
        {children}
      </Text>
      {info && <FieldInfoTooltip description={info} trigger="hover" />}
    </HStack>
  );
}

/** A hook's state or returned object, under its label, as foldable JSON with a copy button. */
export function HookStateBlock({
  label,
  info,
  value,
  testId,
}: {
  label: string;
  info?: string;
  value: Record<string, unknown>;
  testId: string;
}) {
  return (
    <Box>
      <BandLabel info={info}>{label}</BandLabel>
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
          aria-label={`Copy ${label.toLowerCase()}`}
          size="2xs"
          color="fg.subtle"
          position="absolute"
          top={1.5}
          right={1.5}
        />
      </Box>
    </Box>
  );
}

function EntityLabel({ entity }: { entity: CreatedEntity }) {
  if (!entity.url) {
    return (
      <Text textStyle="xs" color="fg" truncate>
        {entity.label}
      </Text>
    );
  }
  return (
    <chakra.a
      href={entity.url}
      target="_blank"
      rel="noopener noreferrer"
      display="inline-flex"
      alignItems="center"
      gap={0.5}
      minWidth={0}
      textStyle="xs"
      color="blue.fg"
      _hover={{ textDecoration: "underline" }}
    >
      <Text as="span" truncate>
        {entity.label}
      </Text>
      <Icon as={ArrowUpRight} boxSize={3} flexShrink={0} />
    </chakra.a>
  );
}

/** One row per entity setup made: its key as the type, then its name or id. */
export function HookCreatedList({ entities }: { entities: CreatedEntity[] }) {
  return (
    <Box>
      <BandLabel>Created</BandLabel>
      <VStack as="ul" aria-label="Created" align="stretch" gap={0.5} data-testid="hook-created">
        {entities.map((entity, index) => (
          <HStack as="li" key={`${entity.type}-${index}`} gap={3} align="baseline">
            <Text textStyle="xs" color="fg.muted" width="120px" flexShrink={0} truncate>
              {entity.type}
            </Text>
            <EntityLabel entity={entity} />
          </HStack>
        ))}
      </VStack>
    </Box>
  );
}
