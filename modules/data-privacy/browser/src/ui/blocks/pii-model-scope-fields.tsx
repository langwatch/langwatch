import { CONTENT_CATEGORIES, type ContentCategory } from "@langwatch/data-privacy-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { SimpleGrid, Text, VStack } from "@langwatch/design-system/primitives";

import { type RuleFormState } from "../../model/data-privacy-rule-config.ts";
import { PiiModelFieldList } from "./pii-model-field-list.tsx";

type ModelScopeFields = Pick<RuleFormState, "piiFields" | "piiSkipCategories">;

const CATEGORY_LABELS: Record<ContentCategory, string> = {
  input: "Input",
  output: "Output",
  system: "System instructions",
  tools: "Tool calls",
};

/** Which JSON fields and content categories deep detection reads, for strict and custom. */
export function PiiModelScopeFields({
  form,
  level,
  readsAroundPatterns,
  onChange,
}: {
  form: ModelScopeFields;
  level: "strict" | "custom";
  readsAroundPatterns: boolean;
  onChange: (patch: Partial<ModelScopeFields>) => void;
}) {
  const toggleCategory = (category: ContentCategory) =>
    onChange({
      piiSkipCategories: form.piiSkipCategories.includes(category)
        ? form.piiSkipCategories.filter((candidate) => candidate !== category)
        : [...form.piiSkipCategories, category],
    });

  return (
    <VStack gap={3} align="stretch" paddingLeft={6} data-testid="pii-model-scope-fields">
      <PiiModelFieldList
        fields={form.piiFields}
        level={level}
        readsAroundPatterns={readsAroundPatterns}
        onChange={(piiFields) => onChange({ piiFields })}
      />
      <VStack gap={1.5} align="stretch">
        <Text fontWeight="600" fontSize="xs">
          Skip deep detection for
        </Text>
        <SimpleGrid columns={2} gap={1} columnGap={4}>
          {CONTENT_CATEGORIES.map((category) => (
            <Checkbox
              key={category}
              size="sm"
              checked={form.piiSkipCategories.includes(category)}
              onCheckedChange={() => toggleCategory(category)}
            >
              <Text fontSize="xs">{CATEGORY_LABELS[category]}</Text>
            </Checkbox>
          ))}
        </SimpleGrid>
      </VStack>
    </VStack>
  );
}
