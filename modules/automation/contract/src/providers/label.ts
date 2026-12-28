import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { SharedDef } from "../provider-types.ts";

/** Same bound as the trace owner's label (TRACE_LABEL_MAX_LENGTH). */
export const AUTOMATION_LABEL_MAX_LENGTH = 200;

const labelActionParamsSchemaDefinition = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Name the label to add to matched traces.")
    .max(
      AUTOMATION_LABEL_MAX_LENGTH,
      `A label is at most ${AUTOMATION_LABEL_MAX_LENGTH} characters.`,
    ),
  /**
   * On an evaluations query: a later passing result of the same evaluation takes the label off.
   * On, the query names one evaluation by EvaluatorId (or the monitor does), else the save refuses.
   */
  removeOnPass: z.boolean().default(true),
});
export interface LabelActionParamsSchema extends Named<typeof labelActionParamsSchemaDefinition> {}
export const labelActionParamsSchema: LabelActionParamsSchema = labelActionParamsSchemaDefinition;
export type LabelActionParams = z.infer<typeof labelActionParamsSchema>;

const definition: SharedDef = {
  action: "ADD_LABEL",
  category: "action",
  label: "Add a label",
  description: "Label matched traces so you can filter them in the traces view.",
  actionParamsSchema: labelActionParamsSchema,
};

export default definition;
