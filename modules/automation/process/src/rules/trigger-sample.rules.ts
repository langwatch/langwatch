import { datasetSampleRateSchema, type TriggerSummary } from "@langwatch/automation-contract";

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const UINT32_RANGE = 0x1_0000_0000;

/** FNV-1a of the trace id, scaled to [0, 1): the same trace always lands on the same value. */
function traceHashUnit(traceId: string): number {
  let hash = FNV_OFFSET;
  for (let index = 0; index < traceId.length; index++) {
    hash ^= traceId.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }

  return hash / UINT32_RANGE;
}

/** The share of matches a trigger keeps, or none when it keeps every match. */
export function deriveTriggerSampleRate(
  trigger: Pick<TriggerSummary, "action" | "actionParams">,
): number | undefined {
  if (trigger.action !== "ADD_TO_DATASET") return undefined;
  const parsed = datasetSampleRateSchema.safeParse(trigger.actionParams.sampleRate);
  if (!parsed.success || parsed.data >= 1) return undefined;

  return parsed.data;
}

/** Whether a match on this trace is kept: stable per trace id, so a redelivery decides alike. */
export function isTraceSampledIn(input: {
  trigger: Pick<TriggerSummary, "action" | "actionParams">;
  traceId: string;
}): boolean {
  const rate = deriveTriggerSampleRate(input.trigger);
  if (rate === undefined) return true;

  return traceHashUnit(input.traceId) < rate;
}
