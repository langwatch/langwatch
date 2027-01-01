/** Saving a changed judge as the next version: what changed, who runs it, which labels move. */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Dialog } from "@langwatch/design-system/dialog";
import { Field, HStack, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { SaveEvaluatorInput } from "../../behavior/use-evaluator-form.ts";
import {
  type AssignedLabel,
  type EvaluatorUse,
  agentJudgeWordsOf,
  type UseAfterSave,
  usesAfterSaveOf,
} from "../../model/evaluator-uses.ts";

/** What the save means for one online evaluation or guardrail, in a few words. */
function useWordsOf({ use, next }: { use: UseAfterSave; next: string }): string {
  const version = use.getsNewVersion ? `gets ${next}` : `stays on v${use.version ?? "?"}`;
  return use.isQueryChanged ? `${version}, query changes` : version;
}

/** What to know before this use gets the new version. */
function UseWarnings({ use, isAgentJudge }: { use: UseAfterSave; isAgentJudge: boolean }) {
  if (!use.getsNewVersion) return null;
  const agentWords = isAgentJudge ? agentJudgeWordsOf(use) : undefined;
  return (
    <>
      {use.missing.length > 0 && (
        <Text textStyle="xs" color="orange.fg">
          Its query does not select {use.missing.map((name) => `{{${name}}}`).join(", ")}
        </Text>
      )}
      {agentWords && (
        <Text textStyle="xs" color="orange.fg">
          {agentWords}
        </Text>
      )}
    </>
  );
}

export function SaveEvaluatorDialog({
  open,
  onClose,
  nextVersion,
  isVersionsUnread,
  uses,
  labels,
  pendingLabels,
  variables,
  examplesWords,
  editedQueries,
  isAgentJudge,
  canMoveLabels,
  isSaving,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  /** Null when the evaluator has no version, or they could not be read. */
  nextVersion: number | null;
  /** The versions could not be read, so who gets the new one and what can move is not known. */
  isVersionsUnread: boolean;
  uses: readonly EvaluatorUse[];
  labels: readonly AssignedLabel[];
  /** The labels an earlier save could not move, ticked from the start. */
  pendingLabels: readonly string[];
  /** What the changed evaluator reads. */
  variables: readonly string[];
  /** What the save changes of the judge's examples; empty when nothing. */
  examplesWords: string;
  /** The variables of each query this save changes too, by online evaluation. */
  editedQueries: Readonly<Record<string, readonly string[]>>;
  /** Whether the new version is an agent judge. */
  isAgentJudge: boolean;
  /** Whether the member holds `evaluators:deploy`. */
  canMoveLabels: boolean;
  isSaving: boolean;
  onSave: (input: SaveEvaluatorInput) => void;
}) {
  const [message, setMessage] = useState("");
  const [moved, setMoved] = useState<readonly string[]>(pendingLabels);
  const next = nextVersion === null ? "the new version" : `v${nextVersion}`;
  const after = usesAfterSaveOf({
    uses,
    movedLabels: moved,
    assigned: labels,
    variables,
    edited: editedQueries,
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={nextVersion === null ? "Save as a new version" : `Save as v${nextVersion}`}
      busy={isSaving}
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ message, labels: moved });
      }}
      primaryAction={{
        type: "submit",
        label: "Save version",
        loading: isSaving,
        "data-testid": "save-version",
      }}
      data-testid="save-evaluator-dialog"
    >
      <VStack align="stretch" gap={4}>
        <Field.Root>
          <Field.Label>What changed?</Field.Label>
          <Textarea
            rows={2}
            autoresize
            placeholder="Optional"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            data-testid="version-message"
          />
        </Field.Root>
        {examplesWords && (
          <Text textStyle="sm" data-testid="examples-change">
            {examplesWords}
          </Text>
        )}
        {isVersionsUnread && (
          <Text textStyle="sm" color="fg.error" role="alert" data-testid="versions-unread">
            Couldn't read the evaluator's versions.
          </Text>
        )}
        {!isVersionsUnread && after.length > 0 && (
          <VStack align="stretch" gap={0} borderWidth="1px" borderRadius="md">
            {after.map((use) => (
              <VStack
                key={use.id}
                align="stretch"
                gap={0}
                paddingX={3}
                paddingY={2}
                borderBottomWidth="1px"
                _last={{ borderBottomWidth: 0 }}
                data-testid={`save-use-${use.id}`}
              >
                <HStack justify="space-between" gap={3}>
                  <Text textStyle="sm" truncate>
                    {use.name}
                  </Text>
                  <Text
                    textStyle="xs"
                    flexShrink={0}
                    color={use.getsNewVersion ? "fg" : "fg.muted"}
                  >
                    {useWordsOf({ use, next })}
                  </Text>
                </HStack>
                <UseWarnings use={use} isAgentJudge={isAgentJudge} />
              </VStack>
            ))}
          </VStack>
        )}
        {canMoveLabels &&
          labels.map(({ label, version }) => (
            <Checkbox
              key={label}
              checked={moved.includes(label)}
              onCheckedChange={({ checked }) =>
                setMoved((held) =>
                  checked === true ? [...held, label] : held.filter((one) => one !== label),
                )
              }
              data-testid={`move-label-${label}`}
            >
              Move {label} from v{version} to {next}
            </Checkbox>
          ))}
      </VStack>
    </Dialog>
  );
}
