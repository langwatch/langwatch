/**
 * The Ask Langy to investigate action's settings: investigations per day and how many findings in
 * a row may go without a reaction before it pauses itself. ADR-264.
 * Spec: modules/automation/specs/trigger-ask-langy.feature
 */
import {
  ASK_LANGY_MAX_PER_DAY_DEFAULT,
  ASK_LANGY_MAX_PER_DAY_MAX,
  ASK_LANGY_MAX_PER_DAY_MIN,
  ASK_LANGY_STOP_AFTER_IGNORED_DEFAULT,
  ASK_LANGY_STOP_AFTER_IGNORED_MAX,
  ASK_LANGY_STOP_AFTER_IGNORED_MIN,
  askLangyActionParamsSchema,
  type AskLangyActionParams,
  type SavedTriggerRow,
} from "@langwatch/automation-contract";
import { Field, Input, VStack } from "@langwatch/design-system/primitives";
import { Sparkles } from "lucide-react";

import type {
  ClientDef,
  ConfigFormProps,
  SummaryIdentity,
} from "../../../../model/provider-types.ts";

export interface AskLangySlice {
  maxPerDay: number;
  stopAfterIgnored: number;
}

function initialSlice(): AskLangySlice {
  return {
    maxPerDay: ASK_LANGY_MAX_PER_DAY_DEFAULT,
    stopAfterIgnored: ASK_LANGY_STOP_AFTER_IGNORED_DEFAULT,
  };
}

function isComplete(slice: AskLangySlice): boolean {
  return askLangyActionParamsSchema.validate(slice);
}

function summary(slice: AskLangySlice, identity: SummaryIdentity): string {
  const name = identity.name || "(unnamed)";
  return `${name} → Langy investigates, at most ${slice.maxPerDay} a day`;
}

function fromTriggerRow(row: SavedTriggerRow): AskLangySlice {
  const params = askLangyActionParamsSchema.safeParse(row.actionParams ?? {});
  return params.success
    ? { maxPerDay: params.data.maxPerDay, stopAfterIgnored: params.data.stopAfterIgnored }
    : initialSlice();
}

function toActionParams(slice: AskLangySlice): AskLangyActionParams {
  return { maxPerDay: slice.maxPerDay, stopAfterIgnored: slice.stopAfterIgnored };
}

function AskLangyConfigForm({ slice, onChange }: ConfigFormProps<AskLangySlice>) {
  return (
    <VStack align="stretch" gap={3}>
      <Field.Root>
        <Field.Label>Investigations per day</Field.Label>
        <Input
          type="number"
          min={ASK_LANGY_MAX_PER_DAY_MIN}
          max={ASK_LANGY_MAX_PER_DAY_MAX}
          value={slice.maxPerDay}
          onChange={(event) => onChange({ ...slice, maxPerDay: Number(event.target.value) })}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>Pause after this many findings with no reaction</Field.Label>
        <Input
          type="number"
          min={ASK_LANGY_STOP_AFTER_IGNORED_MIN}
          max={ASK_LANGY_STOP_AFTER_IGNORED_MAX}
          value={slice.stopAfterIgnored}
          onChange={(event) => onChange({ ...slice, stopAfterIgnored: Number(event.target.value) })}
        />
      </Field.Root>
    </VStack>
  );
}

const client: ClientDef<AskLangySlice> = {
  Icon: Sparkles,
  initialSlice,
  isComplete,
  summary,
  fromTriggerRow,
  toActionParams,
  ConfigForm: AskLangyConfigForm,
};

export default client;
