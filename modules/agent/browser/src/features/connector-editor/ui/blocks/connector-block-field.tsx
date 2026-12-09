import { CodePreview } from "@langwatch/design-system/code-preview";
import {
  Box,
  Button,
  Collapsible,
  HStack,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { expandLabel, previewWindow } from "../../model/connector-code-preview.ts";
import { BLOCK_TITLE_BY_KIND } from "../../model/connector-parameters.ts";
import { isUntouchedBlock, type ConnectorBlockKind } from "../../model/connector-starters.ts";

/** A block's place in the run, so the numbers read as the order blocks run in. */
const STEP_BY_KIND: Record<ConnectorBlockKind, number> = { setup: 1, call: 2, teardown: 3 };

const PURPOSE_BY_KIND: Record<ConnectorBlockKind, string> = {
  setup: "Creates test data before the run",
  call: "Sends each message to your agent",
  teardown: "Cleans up after the run",
};

/** Caps an opened-up block, so a long block scrolls instead of stretching the drawer. */
const EXPANDED_MAX_HEIGHT = "420px";

type ConnectorBlockFieldProps = {
  kind: ConnectorBlockKind;
  code: string;
  error: string | undefined;
  /** The line of this block's code the latest read of the parameters failed on. */
  errorLine?: number | undefined;
  onEdit: () => void;
};

function BlockHeading({ kind }: { kind: ConnectorBlockKind }) {
  return (
    <HStack gap={2.5} minWidth={0} align="baseline">
      <Text
        as="span"
        fontSize="xs"
        color="fg.subtle"
        fontVariantNumeric="tabular-nums"
        width={3}
        flexShrink={0}
      >
        {STEP_BY_KIND[kind]}
      </Text>
      <Text as="span" fontSize="sm" fontWeight="medium" flexShrink={0}>
        {BLOCK_TITLE_BY_KIND[kind]}
      </Text>
      <Text as="span" fontSize="sm" color="fg.muted" truncate>
        {PURPOSE_BY_KIND[kind]}
      </Text>
    </HStack>
  );
}

/** A slim full-width row above or below the snippet that opens the lines hidden on that side. */
function ExpandRow({
  hidden,
  side,
  kind,
  onClick,
}: {
  hidden: number;
  side: "above" | "below";
  kind: ConnectorBlockKind;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="2xs"
      width="full"
      justifyContent="flex-start"
      color="fg.muted"
      fontWeight="normal"
      aria-label={`${expandLabel({ hidden, side })} in ${kind} code`}
      onClick={onClick}
    >
      {side === "above" ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
      {expandLabel({ hidden, side })}
    </Button>
  );
}

/**
 * The block's trimmed code with GitHub-style expand rows, and a click on the code opens the editor.
 * Keyed by the code at the call site, so a changed or saved block starts trimmed again.
 */
function BlockPreview({
  kind,
  code,
  errorLine,
  onEdit,
}: Pick<ConnectorBlockFieldProps, "kind" | "code" | "errorLine" | "onEdit">) {
  const [showAbove, setShowAbove] = useState(false);
  const [showBelow, setShowBelow] = useState(false);
  const preview = previewWindow({ code, errorLine, showAbove, showBelow });
  const isExpanded = showAbove || showBelow;

  // Copy and the expand rows are buttons; a drag-select ends in a click too. Neither opens it.
  const openEditorOnCodeClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    if (window.getSelection()?.toString()) return;
    onEdit();
  };

  return (
    <Box minWidth={0}>
      {preview.hiddenAbove > 0 && (
        <ExpandRow
          hidden={preview.hiddenAbove}
          side="above"
          kind={kind}
          onClick={() => setShowAbove(true)}
        />
      )}
      <Box
        data-testid={`connector-block-code-${kind}`}
        cursor="pointer"
        borderRadius="md"
        _hover={{ outline: "1px solid", outlineColor: "border.emphasized" }}
        onClick={openEditorOnCodeClick}
      >
        <CodePreview
          code={preview.code}
          firstLine={preview.firstLine}
          copyText={code}
          {...(errorLine ? { highlightLine: errorLine } : {})}
          language="python"
          filename={`${kind}.py`}
          lineNumbers
          compact
          {...(isExpanded ? { maxHeight: EXPANDED_MAX_HEIGHT } : {})}
        />
      </Box>
      {preview.hiddenBelow > 0 && (
        <ExpandRow
          hidden={preview.hiddenBelow}
          side="below"
          kind={kind}
          onClick={() => setShowBelow(true)}
        />
      )}
      {isExpanded && (
        <Button
          variant="ghost"
          size="2xs"
          width="full"
          justifyContent="flex-start"
          color="fg.muted"
          fontWeight="normal"
          aria-label={`Show fewer lines in ${kind} code`}
          onClick={() => {
            setShowAbove(false);
            setShowBelow(false);
          }}
        >
          <ChevronUp size={12} />
          Show fewer lines
        </Button>
      )}
    </Box>
  );
}

/**
 * One block on one header row: step, name and purpose, with Edit and a collapse chevron. Call opens
 * by default; Setup and Teardown open once they hold more than their starter. A block opens when an
 * error first appears on it; after that the reader's toggle wins.
 */
export function ConnectorBlockField({
  kind,
  code,
  error,
  errorLine,
  onEdit,
}: ConnectorBlockFieldProps) {
  // Unset until the reader opens or closes the block, so a block seeded or written after mount
  // still opens; once set, the reader's choice outlives edits to the code.
  const [openChoice, setOpenChoice] = useState<boolean | undefined>(error ? true : undefined);
  const [hadError, setHadError] = useState(Boolean(error));
  if (Boolean(error) !== hadError) {
    setHadError(Boolean(error));
    if (error) setOpenChoice(true);
  }
  const isOpen = openChoice ?? (kind === "call" || !isUntouchedBlock({ kind, code }));
  const title = BLOCK_TITLE_BY_KIND[kind];

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setOpenChoice(open)}
      data-testid={`connector-block-${kind}`}
    >
      <HStack gap={3} justify="space-between">
        <BlockHeading kind={kind} />
        <HStack gap={1} flexShrink={0}>
          <Button size="xs" variant="outline" aria-label={`Edit ${title}`} onClick={onEdit}>
            Edit
          </Button>
          <Collapsible.Trigger asChild>
            <IconButton
              size="xs"
              variant="outline"
              aria-label={isOpen ? `Collapse ${title}` : `Expand ${title}`}
            >
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </IconButton>
          </Collapsible.Trigger>
        </HStack>
      </HStack>
      <Collapsible.Content>
        <VStack align="stretch" gap={2} paddingTop={2} paddingStart={5}>
          <BlockPreview key={code} kind={kind} code={code} errorLine={errorLine} onEdit={onEdit} />
          {error && (
            <HStack
              gap={2}
              align="start"
              justify="space-between"
              data-testid={`connector-block-error-${kind}`}
            >
              <Text fontSize="sm" color="fg.error" role="alert" flex={1} minWidth={0}>
                {error}
              </Text>
              <Button
                size="xs"
                variant="outline"
                flexShrink={0}
                aria-label={`Fix ${title} in editor`}
                onClick={onEdit}
              >
                Fix in editor
              </Button>
            </HStack>
          )}
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
