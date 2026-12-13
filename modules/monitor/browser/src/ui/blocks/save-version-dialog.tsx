/**
 * Saving a changed How to judge on an existing evaluation: it appends the next evaluator
 * version with an optional message, and can move the label the evaluation follows onto it.
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Dialog } from "@langwatch/design-system/dialog";
import { Field, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { SaveVersionInput } from "../../behavior/use-online-evaluation-form.ts";

export function SaveVersionDialog({
  open,
  onClose,
  nextVersion,
  label,
  isSaving,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  /** The number the new version gets; null while the versions are still loading. */
  nextVersion: number | null;
  /** The label the evaluation follows, if any. */
  label: string | undefined;
  isSaving: boolean;
  onSave: (input: SaveVersionInput) => void;
}) {
  const [message, setMessage] = useState("");
  const [moveLabel, setMoveLabel] = useState(true);
  const versionName = nextVersion === null ? "a new version" : `v${nextVersion}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Save as ${versionName}`}
      busy={isSaving}
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ message, moveLabel: !!label && moveLabel });
      }}
      primaryAction={{
        type: "submit",
        label: "Save version",
        loading: isSaving,
        "data-testid": "save-version",
      }}
      data-testid="save-version-dialog"
    >
      <VStack align="stretch" gap={4}>
        <Text textStyle="sm" color="fg.muted">
          How to judge changed, so this save keeps the old evaluator version and adds {versionName}.
          The query and when it runs are saved on the evaluation, not the version.
        </Text>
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
        {label && (
          <Checkbox
            checked={moveLabel}
            onCheckedChange={({ checked }) => setMoveLabel(checked === true)}
            data-testid="move-label"
          >
            Move {label} to {versionName}, so the evaluation runs it
          </Checkbox>
        )}
        {label && !moveLabel && (
          <Text textStyle="xs" color="fg.muted">
            The evaluation keeps running the version {label} points at.
          </Text>
        )}
      </VStack>
    </Dialog>
  );
}
