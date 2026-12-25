/**
 * The Add a label action in the automation drawer: the label written on matched traces, and on an
 * evaluations query whether a later passing result takes it off.
 * Spec: modules/automation/specs/trigger-add-label.feature
 */
import {
  AUTOMATION_LABEL_MAX_LENGTH,
  labelActionParamsSchema,
  type LabelActionParams,
  type SavedTriggerRow,
} from "@langwatch/automation-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Field, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { Tag } from "lucide-react";

import type {
  ClientDef,
  ConfigFormProps,
  SummaryIdentity,
} from "../../../../model/provider-types.ts";

export interface LabelSlice {
  label: string;
  removeOnPass: boolean;
}

function initialSlice(): LabelSlice {
  return { label: "", removeOnPass: true };
}

function isComplete(slice: LabelSlice): boolean {
  return labelActionParamsSchema.validate({ label: slice.label });
}

function summary(slice: LabelSlice, identity: SummaryIdentity): string {
  const name = identity.name || "(unnamed)";
  return `${name} → label ${slice.label.trim() || "(none yet)"}`;
}

function fromTriggerRow(row: SavedTriggerRow): LabelSlice {
  const params = labelActionParamsSchema.safeParse(row.actionParams ?? {});
  return params.success
    ? { label: params.data.label, removeOnPass: params.data.removeOnPass }
    : initialSlice();
}

function toActionParams(slice: LabelSlice): LabelActionParams {
  return { label: slice.label.trim(), removeOnPass: slice.removeOnPass };
}

function LabelConfigForm({ slice, onChange }: ConfigFormProps<LabelSlice>) {
  return (
    <VStack align="stretch" gap={3}>
      <Field.Root>
        <Field.Label>Label</Field.Label>
        <Input
          value={slice.label}
          maxLength={AUTOMATION_LABEL_MAX_LENGTH}
          placeholder="needs-review"
          onChange={(event) => onChange({ ...slice, label: event.target.value })}
        />
        <Field.HelperText>Filter on it in the traces view with label:{"<name>"}.</Field.HelperText>
      </Field.Root>
      <Checkbox
        checked={slice.removeOnPass}
        onCheckedChange={({ checked }) => onChange({ ...slice, removeOnPass: checked === true })}
      >
        <Text as="span" textStyle="sm">
          On an evaluations query, take it off when a later result passes
        </Text>
      </Checkbox>
    </VStack>
  );
}

const client: ClientDef<LabelSlice> = {
  Icon: Tag,
  initialSlice,
  isComplete,
  summary,
  fromTriggerRow,
  toActionParams,
  ConfigForm: LabelConfigForm,
};

export default client;
