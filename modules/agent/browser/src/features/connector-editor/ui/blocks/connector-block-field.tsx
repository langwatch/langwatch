import { CodePreview } from "@langwatch/design-system/code-preview";
import {
  Badge,
  Button,
  Collapsible,
  Field,
  HStack,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ConnectorBlockKind } from "../../model/connector-starters.ts";

const TITLE_BY_KIND: Record<ConnectorBlockKind, string> = {
  setup: "Setup",
  call: "Call",
  teardown: "Teardown",
};

const HELP_BY_KIND: Record<ConnectorBlockKind, string> = {
  setup: "Runs once before the first turn. Return { state, secrets? }.",
  call: "Runs every turn: send the message to your API and return { reply, state? }.",
  teardown: "Runs once after the last turn, with the run's latest state.",
};

type ConnectorBlockFieldProps = {
  kind: ConnectorBlockKind;
  code: string | null;
  isOptional: boolean;
  error: string | undefined;
  onAdd: () => void;
  onRemove: () => void;
  onEdit: () => void;
};

/**
 * One block's code. The call block is always open; an optional block collapses to its title and
 * whether it is added, and opens on an error or once added.
 */
export function ConnectorBlockField(props: ConnectorBlockFieldProps) {
  return props.isOptional ? <OptionalBlockField {...props} /> : <CallBlockField {...props} />;
}

function CallBlockField({ kind, code, error, onEdit }: ConnectorBlockFieldProps) {
  const title = TITLE_BY_KIND[kind];
  return (
    <Field.Root required invalid={Boolean(error)} data-testid={`connector-block-${kind}`}>
      <Field.Label>{title}</Field.Label>
      <Field.HelperText>{HELP_BY_KIND[kind]}</Field.HelperText>
      <BlockCode kind={kind} code={code ?? ""} onEdit={onEdit} />
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

function OptionalBlockField({
  kind,
  code,
  error,
  onAdd,
  onRemove,
  onEdit,
}: ConnectorBlockFieldProps) {
  const [openChoice, setOpenChoice] = useState(false);
  const isOpen = Boolean(error) || openChoice;
  const title = TITLE_BY_KIND[kind];
  const isAdded = code !== null;

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setOpenChoice(open)}
      data-testid={`connector-block-${kind}`}
    >
      <HStack gap={2}>
        <Collapsible.Trigger
          display="flex"
          alignItems="center"
          gap={2}
          flex={1}
          cursor="pointer"
          textAlign="start"
        >
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Text as="span" fontSize="sm" fontWeight="medium">
            {title}
          </Text>
          <Badge size="sm" variant="subtle" colorPalette={isAdded ? "green" : "gray"}>
            {isAdded ? "Added" : "Not added"}
          </Badge>
        </Collapsible.Trigger>
        {!isAdded && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setOpenChoice(true);
              onAdd();
            }}
          >
            <Plus size={14} /> Add {title.toLowerCase()}
          </Button>
        )}
      </HStack>
      <Collapsible.Content>
        <VStack align="stretch" gap={2} paddingTop={2}>
          <Text fontSize="sm" color="fg.muted">
            {HELP_BY_KIND[kind]}
          </Text>
          {isAdded && (
            <BlockCode kind={kind} code={code} onEdit={onEdit}>
              <Button size="xs" variant="ghost" onClick={onRemove}>
                <Trash2 size={14} /> Remove {title.toLowerCase()}
              </Button>
            </BlockCode>
          )}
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

/** A block's code preview and the control that opens its editor, with any extra controls. */
function BlockCode({
  kind,
  code,
  onEdit,
  children,
}: {
  kind: ConnectorBlockKind;
  code: string;
  onEdit: () => void;
  children?: ReactNode;
}) {
  return (
    <VStack align="stretch" gap={2} width="full">
      <CodePreview code={code} language="python" filename={`${kind}.py`} lineNumbers compact />
      <HStack gap={2}>
        <Button size="xs" variant="outline" onClick={onEdit}>
          Edit {TITLE_BY_KIND[kind].toLowerCase()} code
        </Button>
        {children}
      </HStack>
    </VStack>
  );
}
