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
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";

import { previewWindow } from "../../model/connector-code-preview.ts";
import { BLOCK_TITLE_BY_KIND } from "../../model/connector-parameters.ts";
import type { ConnectorBlockKind } from "../../model/connector-starters.ts";

/** A block's place in the run, so the numbers read as the order blocks run in. */
const STEP_BY_KIND: Record<ConnectorBlockKind, number> = { setup: 1, call: 2, teardown: 3 };

const PURPOSE_BY_KIND: Record<ConnectorBlockKind, string> = {
  setup: "Creates test data before the run",
  call: "Sends each message to your agent",
  teardown: "Cleans up after the run",
};

/** About six lines of code: enough to recognise a block, short enough to keep the drawer calm. */
const PREVIEW_MAX_HEIGHT = "132px";

type ConnectorBlockFieldProps = {
  kind: ConnectorBlockKind;
  code: string | null;
  isOptional: boolean;
  error: string | undefined;
  /** The line of this block's code the latest read of the parameters failed on. */
  errorLine?: number | undefined;
  onAdd: () => void;
  onRemove: () => void;
  onEdit: () => void;
};

/**
 * One block on one header row: its step, name and purpose, with its actions on the right. Call
 * opens by default, a freshly added block opens, a saved optional one stays closed, and any block
 * opens on an error. A block not added offers only its Add action.
 */
export function ConnectorBlockField(props: ConnectorBlockFieldProps) {
  const { kind, code, isOptional, onAdd } = props;
  // The block's own state, so a freshly added block opens while a saved optional one stays closed.
  const [openChoice, setOpenChoice] = useState(!isOptional);
  if (isOptional && code === null) {
    return (
      <HStack gap={3} justify="space-between" data-testid={`connector-block-${kind}`}>
        <BlockHeading kind={kind} />
        <Button
          size="xs"
          variant="outline"
          aria-label={`Add ${kind}`}
          onClick={() => {
            setOpenChoice(true);
            onAdd();
          }}
        >
          <Plus size={14} /> Add
        </Button>
      </HStack>
    );
  }
  return (
    <AddedBlock {...props} code={code ?? ""} isOpen={openChoice} onOpenChange={setOpenChoice} />
  );
}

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

function AddedBlock({
  kind,
  code,
  isOptional,
  error,
  errorLine,
  onRemove,
  onEdit,
  isOpen: isOpenChoice,
  onOpenChange,
}: Omit<ConnectorBlockFieldProps, "code" | "onAdd"> & {
  code: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isOpen = Boolean(error) || isOpenChoice;
  const title = BLOCK_TITLE_BY_KIND[kind];
  const preview = previewWindow({ code, errorLine });

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => onOpenChange(open)}
      data-testid={`connector-block-${kind}`}
    >
      <HStack gap={3} justify="space-between">
        <BlockHeading kind={kind} />
        <HStack gap={1} flexShrink={0}>
          <Button size="xs" variant="outline" aria-label={`Edit ${kind} code`} onClick={onEdit}>
            Edit
          </Button>
          {isOptional && (
            <Button
              size="xs"
              variant="ghost"
              color="fg.muted"
              aria-label={`Remove ${kind}`}
              onClick={onRemove}
            >
              Remove
            </Button>
          )}
          <Collapsible.Trigger asChild>
            <IconButton size="xs" variant="ghost" aria-label={`${title} code`}>
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </IconButton>
          </Collapsible.Trigger>
        </HStack>
      </HStack>
      <Collapsible.Content>
        <VStack align="stretch" gap={2} paddingTop={2} paddingStart={5}>
          <Box minWidth={0}>
            <CodePreview
              code={preview.code}
              firstLine={preview.firstLine}
              copyText={code}
              {...(errorLine ? { highlightLine: errorLine } : {})}
              language="python"
              filename={`${kind}.py`}
              lineNumbers
              compact
              maxHeight={PREVIEW_MAX_HEIGHT}
            />
          </Box>
          {error && (
            <Text fontSize="sm" color="fg.error" role="alert">
              {error}
            </Text>
          )}
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
