import {
  PRECONDITION_FIELD_RULES,
  PRECONDITION_OFFERED_FIELDS,
  type PreconditionField,
} from "@langwatch/analytics-contract";
import { availableFilters, type FilterField } from "@langwatch/analytics-filters";
import type { CheckPreconditionRule } from "@langwatch/trace-contract";

/** Allowed rules per field, from the registry the run on the worker matches with. */
export const PRECONDITION_ALLOWED_RULES: Readonly<
  Record<PreconditionField, readonly CheckPreconditionRule[]>
> = PRECONDITION_FIELD_RULES;

/** Labels for precondition-only fields not in the filter registry */
const EXTRA_FIELD_LABELS: Partial<Record<PreconditionField, string>> = {
  input: "Input",
  output: "Output",
};

/**
 * Returns fields that can be used as preconditions (non-empty allowed rules),
 * with their human-readable label from the filter registry.
 */
export function getAvailablePreconditionFields(): {
  field: PreconditionField;
  label: string;
  allowedRules: CheckPreconditionRule[];
}[] {
  return PRECONDITION_OFFERED_FIELDS.map((field) => ({
    field,
    label: getFieldLabel(field),
    allowedRules: [...PRECONDITION_FIELD_RULES[field]],
  }));
}

/**
 * Returns the human-readable label for a precondition field.
 */
export function getFieldLabel(field: PreconditionField): string {
  const extraLabel = EXTRA_FIELD_LABELS[field];
  if (extraLabel) return extraLabel;

  // Look up in the filter registry
  const filterDef = availableFilters[field as FilterField];
  if (filterDef) return filterDef.name;

  return field;
}
