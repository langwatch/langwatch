/**
 * The required fields a run has no value for. An empty text or an empty list is a value: two
 * missing texts would be equal, and a judge asked about a missing one would answer over blank text.
 */
import { convertTo } from "@langwatch/dataset-contract";

import { LIST_FIELDS } from "./judge-prompt-conditions.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

export function missingRequiredFieldsOf({
  requiredFields,
  data,
}: {
  requiredFields: readonly string[];
  data: Readonly<Record<string, unknown>>;
}): string[] {
  const valueOf = (field: string) =>
    LIST_FIELDS.has(field) ? toLangevalsContexts(data[field]) : convertTo(data[field], "string");
  return requiredFields.filter((field) => valueOf(field) === undefined);
}
