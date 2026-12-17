/** The decision models How to judge names, beside the project's own. Pure. */
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";

/** LangWatch's hosted decision model, as a saved judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_WRITTEN_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

export type DecisionModelOption = Readonly<{ value: string; label: string }>;
