/**
 * The examples a judge learns from, as its editor changes them: removed one by one, and added from
 * the corrections of the results it gave. Nothing is written before Save.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Plus } from "lucide-react";
import { useState } from "react";

import { EXAMPLE_COPY_NOTE, type JudgeExampleRow } from "../../model/judge-examples.ts";
import type { ReviewExampleRow } from "../../model/online-evaluation-review.ts";
import { FieldGroup } from "../elements/field-group.tsx";
import { JudgeExampleLine } from "../elements/judge-example-line.tsx";

/** The corrections to tick; the ticked ones are added together. */
function CorrectionList({
  corrections,
  hasMore,
  room,
  onAdd,
}: {
  corrections: readonly ReviewExampleRow[];
  hasMore: boolean;
  room: number;
  onAdd: (annotationIds: readonly string[]) => void;
}) {
  const [picked, setPicked] = useState<readonly string[]>([]);
  // The list is read again while it is open, so one ticked can be gone from it.
  const ticked = picked.filter((id) => corrections.some((it) => it.annotationId === id));
  return (
    <VStack align="stretch" gap={3}>
      <Text textStyle="2xs" color="fg.muted">
        {EXAMPLE_COPY_NOTE}
      </Text>
      <VStack align="stretch" gap={2} maxHeight="320px" overflowY="auto">
        {corrections.map((correction) => {
          const { annotationId } = correction;
          const isTicked = ticked.includes(annotationId);
          return (
            <Checkbox
              key={annotationId}
              checked={isTicked}
              disabled={!isTicked && ticked.length >= room}
              alignItems="start"
              width="full"
              onCheckedChange={({ checked }) =>
                setPicked((held) =>
                  checked === true
                    ? [...held, annotationId]
                    : held.filter((one) => one !== annotationId),
                )
              }
            >
              <JudgeExampleLine example={correction} />
            </Checkbox>
          );
        })}
      </VStack>
      {hasMore && (
        <Text textStyle="2xs" color="fg.muted" data-testid="corrections-cut">
          Only recent corrections are listed.
        </Text>
      )}
      <Button
        size="xs"
        alignSelf="end"
        disabled={ticked.length === 0}
        onClick={() => onAdd(ticked)}
        data-testid="add-corrections"
      >
        {ticked.length === 0 ? "Add" : `Add ${ticked.length}`}
      </Button>
    </VStack>
  );
}

function CorrectionPicker({
  corrections,
  hasMore,
  retry,
  room,
  onAdd,
}: {
  corrections: readonly ReviewExampleRow[];
  hasMore: boolean;
  /** Set when the corrections could not be read. */
  retry: (() => void) | undefined;
  room: number;
  onAdd: (annotationIds: readonly string[]) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  if (retry) {
    return (
      <Button size="xs" variant="ghost" onClick={retry}>
        Couldn't read the reviews. Retry
      </Button>
    );
  }
  if (corrections.length === 0) {
    if (!hasMore) return null;
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="corrections-cut">
        No recent corrections to add. Older ones are not listed.
      </Text>
    );
  }
  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={({ open }) => setIsOpen(open)}
      positioning={{ placement: "bottom-start" }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <Button size="xs" variant="outline" disabled={room === 0} data-testid="add-from-reviews">
          <Plus size={12} /> Add from reviews
        </Button>
      </Popover.Trigger>
      <Popover.Content width="420px" aria-label="Add from reviews">
        <Popover.Body padding={3}>
          <CorrectionList
            corrections={corrections}
            hasMore={hasMore}
            room={room}
            onAdd={(annotationIds) => {
              onAdd(annotationIds);
              setIsOpen(false);
            }}
          />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}

export function JudgeExamples({
  examples,
  max,
  onRemove,
  ...picker
}: {
  examples: readonly JudgeExampleRow[];
  max: number;
  corrections: readonly ReviewExampleRow[];
  /** Whether older corrections were left out of the list. */
  hasMore: boolean;
  /** Set when the corrections could not be read. */
  retry: (() => void) | undefined;
  /** How many more the judge can take. */
  room: number;
  onAdd: (annotationIds: readonly string[]) => void;
  onRemove: (annotationId: string) => void;
}) {
  return (
    <FieldGroup label="Examples">
      <VStack align="stretch" gap={2} data-testid="judge-examples">
        <HStack gap={3} minHeight="32px">
          <Text textStyle="xs" color="fg.muted" data-testid="judge-examples-count">
            {examples.length} of {max}
          </Text>
          <CorrectionPicker {...picker} />
        </HStack>
        {examples.map((example) => (
          <JudgeExampleLine
            key={example.annotationId}
            example={example}
            warning={example.notUsed || undefined}
          >
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Remove example ${example.text || example.annotationId}`}
              onClick={() => onRemove(example.annotationId)}
            >
              Remove
            </Button>
          </JudgeExampleLine>
        ))}
      </VStack>
    </FieldGroup>
  );
}
