import { Box, Code, HStack, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { AlertCircle } from "lucide-react";

import { InputSchemaParameters } from "../../../../ui/blocks/input-schema-parameters.tsx";
import { SectionTitle } from "../../../../ui/elements/section-title.tsx";
import {
  BLOCK_TITLE_BY_KIND,
  type ConnectorInputUsedBy,
  type ConnectorParametersView,
} from "../../model/connector-parameters.ts";

const DECLARE_EXAMPLE = 'def __call__(self, input: dict, tier: Literal["free", "gold"] = "free")';

/**
 * The parameters the blocks' code declares, read only; the code is the one
 * place to change them.
 */
export function ConnectorParametersSection({
  view,
  isDeriving,
}: {
  view: ConnectorParametersView;
  isDeriving: boolean;
}) {
  return (
    <VStack
      align="stretch"
      gap={2}
      aria-busy={isDeriving}
      data-testid="connector-parameters-section"
    >
      <SectionTitle
        title="Parameters"
        hint="Defaults come from your code; override per scenario."
      />
      {view.issue && <IssueLine text={view.issue} />}
      {isDeriving && (
        <HStack gap={2} color="fg.muted">
          <Spinner size="xs" />
          <Text fontSize="xs">Reading parameters from your code</Text>
        </HStack>
      )}
      {view.source === "legacy" && (
        <Text fontSize="sm" color="fg.muted" data-testid="connector-parameters-legacy">
          Declared in the old editor; add types in code to change them.
        </Text>
      )}
      <InputSchemaParameters
        schema={view.schema}
        {...(view.usedBy ? { usedBy: usedByText(view.usedBy) } : {})}
        empty={<DeclareHint />}
      />
    </VStack>
  );
}

function IssueLine({ text }: { text: string }) {
  return (
    <HStack
      gap={2}
      align="start"
      as="output"
      color="fg.warning"
      data-testid="connector-parameters-issue"
    >
      <Box as="span" flexShrink={0} paddingTop="3px">
        <AlertCircle size={14} />
      </Box>
      <Text fontSize="sm">{text}</Text>
    </HStack>
  );
}

function DeclareHint() {
  return (
    <Text fontSize="sm" color="fg.muted" data-testid="connector-parameters-empty">
      No parameters yet. Add typed arguments after <Code fontSize="xs">input</Code> in a block, for
      example <Code fontSize="xs">{DECLARE_EXAMPLE}</Code>
    </Text>
  );
}

function usedByText(usedBy: ConnectorInputUsedBy): Record<string, string> {
  return Object.fromEntries(
    Object.entries(usedBy).flatMap(([name, blocks]): [string, string][] =>
      blocks.length > 0 ? [[name, blocks.map((kind) => BLOCK_TITLE_BY_KIND[kind]).join(", ")]] : [],
    ),
  );
}
