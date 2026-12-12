import { CONTENT_CATEGORIES, type ContentCategory } from "@langwatch/data-privacy-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Box, Button, SimpleGrid, Text, VStack } from "@langwatch/design-system/primitives";
import { Plus } from "lucide-react";

import {
  PII_FIELDS_MAX,
  piiFieldError,
  type RuleFormState,
} from "../../model/data-privacy-rule-config.ts";
import { PatternListField } from "../elements/pattern-list-field.tsx";

type ModelScopeFields = Pick<RuleFormState, "piiFields" | "piiSkipCategories">;

const CATEGORY_LABELS: Record<ContentCategory, string> = {
  input: "Input",
  output: "Output",
  system: "System instructions",
  tools: "Tool calls",
};

/** Text outside the listed fields keeps the pattern-based floor only. */
export const PII_FIELDS_FLOOR_NOTE =
  "Text outside these fields only gets pattern-based redaction (emails, IBANs, cards, phones).";

/** Which JSON fields and content categories deep detection reads, for strict and custom. */
export function PiiModelScopeFields({
  form,
  onChange,
}: {
  form: ModelScopeFields;
  onChange: (patch: Partial<ModelScopeFields>) => void;
}) {
  const toggleCategory = (category: ContentCategory) =>
    onChange({
      piiSkipCategories: form.piiSkipCategories.includes(category)
        ? form.piiSkipCategories.filter((candidate) => candidate !== category)
        : [...form.piiSkipCategories, category],
    });

  const atLimit = form.piiFields.length >= PII_FIELDS_MAX;

  return (
    <VStack gap={3} align="stretch" paddingLeft={6} data-testid="pii-model-scope-fields">
      <VStack gap={2} align="stretch">
        <VStack align="start" gap={0}>
          <Text fontWeight="600" fontSize="sm">
            Deep detection fields
          </Text>
          <Text fontSize="xs" color="fg.muted">
            Send only the values of these JSON keys to deep detection, wherever they appear.
          </Text>
        </VStack>
        <PatternListField
          patterns={form.piiFields}
          onChange={(piiFields) => onChange({ piiFields })}
          errorOf={piiFieldError}
          placeholder="user_name"
          label="Deep detection field"
          removeLabel="deep detection field"
        />
        <Box>
          <Button
            size="xs"
            variant="ghost"
            disabled={atLimit}
            onClick={() => onChange({ piiFields: [...form.piiFields, ""] })}
          >
            <Plus size={14} /> Add field
          </Button>
        </Box>
        {atLimit && (
          <Text fontSize="xs" color="fg.muted" data-testid="pii-fields-limit">
            A rule holds at most {PII_FIELDS_MAX} fields.
          </Text>
        )}
        <Text fontSize="xs" color="fg.muted" data-testid="pii-fields-note">
          {form.piiFields.some((field) => field.trim().length > 0)
            ? PII_FIELDS_FLOOR_NOTE
            : "With no fields, deep detection reads all text."}
        </Text>
      </VStack>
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
