import { Button, HStack, IconButton, Input, VStack } from "@langwatch/design-system/primitives";
/** The reasons a decision model judge picks from when a run fails (ADR-240). */
import { DECISION_REASONS_MAX } from "@langwatch/evaluator-contract";
import { Plus, X } from "lucide-react";

import type { JudgeDraft } from "../../model/online-evaluation-judge.ts";
import { FieldGroup } from "../elements/field-group.tsx";

export function DecisionReasons({
  judge,
  onChange,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  if (judge.resultType === "score") return null;
  const { reasons } = judge;
  const set = (index: number, name: string) =>
    onChange({ ...judge, reasons: reasons.map((reason, at) => (at === index ? name : reason)) });

  return (
    <FieldGroup
      label="Reasons on fail"
      error={error}
      helper={`Read only when a trace fails and stored as its reason. "other" is always offered.`}
    >
      <VStack align="stretch" gap={2} width="full" data-testid="decision-reasons">
        {reasons.map((reason, index) => (
          <HStack key={index} gap={2}>
            <Input
              size="sm"
              aria-label={`Reason ${index + 1}`}
              placeholder="such as wrong_order_status"
              value={reason}
              onChange={(event) => set(index, event.target.value)}
            />
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={`Remove reason ${index + 1}`}
              onClick={() =>
                onChange({ ...judge, reasons: reasons.filter((_reason, at) => at !== index) })
              }
            >
              <X size={14} />
            </IconButton>
          </HStack>
        ))}
        {reasons.length < DECISION_REASONS_MAX && (
          <Button
            size="xs"
            variant="ghost"
            alignSelf="start"
            onClick={() => onChange({ ...judge, reasons: [...reasons, ""] })}
          >
            <Plus size={14} /> Add reason
          </Button>
        )}
      </VStack>
    </FieldGroup>
  );
}
