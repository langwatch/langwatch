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

import type { JudgeExampleRow } from "../../model/judge-examples.ts";
import type { ReviewExampleRow } from "../../model/online-evaluation-review.ts";
import { FieldGroup } from "../elements/field-group.tsx";
import { JudgeExampleLine } from "../elements/judge-example-line.tsx";

/** The corrections to tick; the ticked ones are added together. */
function CorrectionList({
  corrections,
  room,
  onAdd,
}: {
  corrections: readonly ReviewExampleRow[];
  room: number;
  onAdd: (annotationIds: readonly string[]) => void;
}) {
  const [ticked, setTicked] = useState<readonly string[]>([]);
  return (
    <VStack align="stretch" gap={3}>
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
                setTicked((held) =>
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
  retry,
  room,
  onAdd,
}: {
  corrections: readonly ReviewExampleRow[];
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
  if (corrections.length === 0) return null;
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
