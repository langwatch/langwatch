/**
 * Saving a changed How to judge on an existing evaluation: it appends the next evaluator
 * version with an optional message, and can move the label the evaluation follows onto it.
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Dialog } from "@langwatch/design-system/dialog";
import { Field, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { SaveVersionInput } from "../../behavior/use-online-evaluation-form.ts";

const COMPARING = "Comparing with the latest version";

export function SaveVersionDialog({
  open,
  onClose,
  nextVersion,
  examplesWords,
  isComparing,
  label,
  canMoveLabel,
  isSaving,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  /** The number the new version gets; null while the versions are still loading. */
  nextVersion: number | null;
  /** What the save changes of the judge's examples; empty when nothing. */
  examplesWords: string;
  /** Whether the latest version is still being read, so the change against it is not known yet. */
  isComparing: boolean;
  /** The label the evaluation follows, if any. */
  label: string | undefined;
  /** Whether the member may move a label (`evaluators:deploy`); without it the label stays. */
  canMoveLabel: boolean;
  isSaving: boolean;
  onSave: (input: SaveVersionInput) => void;
}) {
  const [message, setMessage] = useState("");
  const [moveLabel, setMoveLabel] = useState(canMoveLabel);
  const versionName = nextVersion === null ? "a new version" : `v${nextVersion}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Save as ${versionName}`}
      busy={isSaving}
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ message, moveLabel: !!label && canMoveLabel && moveLabel });
      }}
      primaryAction={{
        type: "submit",
        label: "Save version",
        loading: isSaving,
        ...(isComparing && !isSaving ? { disabledReason: COMPARING } : {}),
        "data-testid": "save-version",
      }}
      data-testid="save-version-dialog"
    >
      <VStack align="stretch" gap={4}>
        <Field.Root>
          <Field.Label>What changed?</Field.Label>
          <Textarea
            rows={2}
            autoresize
            placeholder="Optional, such as: Fail on partial answers too"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            data-testid="version-message"
          />
        </Field.Root>
        {(isComparing || examplesWords) && (
          <Text textStyle="sm" data-testid="examples-change">
            {isComparing ? COMPARING : examplesWords}
          </Text>
        )}
        {label && canMoveLabel && (
          <Checkbox
            checked={moveLabel}
            onCheckedChange={({ checked }) => setMoveLabel(checked === true)}
            data-testid="move-label"
          >
            Move {label} to {versionName}, so the evaluation runs it
          </Checkbox>
        )}
        {label && (!canMoveLabel || !moveLabel) && (
          <Text textStyle="xs" color="fg.muted" data-testid="label-stays">
            The evaluation keeps running the version {label} points at.
            {!canMoveLabel && " Moving it needs permission to deploy evaluators."}
          </Text>
        )}
      </VStack>
    </Dialog>
  );
}
