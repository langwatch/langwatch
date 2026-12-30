import {
  filterFieldsEnum,
  PRECONDITION_OFFERED_FIELDS,
  PRECONDITION_RULES,
} from "@langwatch/analytics-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

const checkPreconditionRuleSchema = z.enum(PRECONDITION_RULES);

export type CheckPreconditionRule = z.infer<typeof checkPreconditionRuleSchema>;

/** All fields usable in preconditions: every FilterField plus input/output */
const checkPreconditionFieldsSchema = z.union(
  [filterFieldsEnum, z.literal("input"), z.literal("output")],
  {
    error: ({ input }) =>
      `Unknown field ${JSON.stringify(input)}. Fields: ${PRECONDITION_OFFERED_FIELDS.join(", ")}.`,
  },
);

export type CheckPreconditionFields = z.infer<typeof checkPreconditionFieldsSchema>;

const checkPreconditionSchema = z.object({
  field: checkPreconditionFieldsSchema,
  rule: checkPreconditionRuleSchema,
  value: z.string().min(1).max(500),
  /** Key for nested filters (e.g., metadata key name for metadata.value) */
  key: z.string().optional(),
  /** Subkey for double-nested filters (e.g., event detail key) */
  subkey: z.string().optional(),
});

export type CheckPrecondition = z.infer<typeof checkPreconditionSchema>;

const checkPreconditionsSchemaDefinition = z.array(checkPreconditionSchema);
export interface CheckPreconditionsSchema extends Named<
  typeof checkPreconditionsSchemaDefinition
> {}
export const checkPreconditionsSchema: CheckPreconditionsSchema =
  checkPreconditionsSchemaDefinition;

export type CheckPreconditions = z.infer<typeof checkPreconditionsSchema>;
