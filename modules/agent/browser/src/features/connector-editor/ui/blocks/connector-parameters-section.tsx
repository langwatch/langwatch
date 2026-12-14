import { Box, Code, HStack, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { AlertCircle } from "lucide-react";

import { InputSchemaParameters } from "../../../../ui/blocks/input-schema-parameters.tsx";
import { SectionTitle } from "../../../../ui/elements/section-title.tsx";
import {
  type ConnectorInputUsedBy,
  type ConnectorParametersIssue,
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
      {view.issue && <IssueNote issue={view.issue} hasSchema={view.schema !== undefined} />}
      {isDeriving && (
        <HStack gap={2} color="fg.muted">
          <Spinner size="xs" />
          <Text fontSize="xs">Reading parameters from your code</Text>
        </HStack>
      )}
      <InputSchemaParameters
        schema={view.schema}
        {...(view.usedBy ? { definedIn: definedInOf(view.usedBy) } : {})}
        empty={view.issue ? null : <DeclareHint />}
      />
    </VStack>
  );
}

/**
 * An error tied to no block reads here in full. A block's own error shows at that block, so the
 * section only says the parameters shown are the last ones read.
 */
function IssueNote({ issue, hasSchema }: { issue: ConnectorParametersIssue; hasSchema: boolean }) {
  if (issue.block) {
    return hasSchema && issue.whenShown ? (
      <Text fontSize="xs" color="fg.muted" data-testid="connector-parameters-stale">
        {issue.whenShown}
      </Text>
    ) : null;
  }
  return (
    <HStack
      gap={2}
      align="start"
      as="output"
      color="fg.error"
      data-testid="connector-parameters-issue"
    >
      <Box as="span" flexShrink={0} paddingTop="3px">
        <AlertCircle size={14} />
      </Box>
      <Text fontSize="sm" flex={1} minWidth={0}>
        {issue.text}
      </Text>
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

/**
 * Each block using an input declares it alike, so the first in run order is where it is
 * defined.
 */
function definedInOf(usedBy: ConnectorInputUsedBy): Record<string, string> {
  return Object.fromEntries(
    Object.entries(usedBy).flatMap(([name, [first]]): [string, string][] =>
      first ? [[name, first]] : [],
    ),
  );
}
