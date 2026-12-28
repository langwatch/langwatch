import { Box, Button, Text, VStack } from "@langwatch/design-system/primitives";
import { Plus } from "lucide-react";

import {
  PII_FIELDS_MAX,
  piiFieldError,
  validPiiFields,
} from "../../model/data-privacy-rule-config.ts";
import { PatternListField } from "../elements/pattern-list-field.tsx";

/** Text outside the listed fields keeps the pattern-based floor only. */
export const PII_FIELDS_FLOOR_NOTE =
  "Text outside these fields only gets pattern-based redaction (emails, IBANs, cards, phones).";

/** At Custom the floor is only the fast detection the rule selects. */
export const PII_FIELDS_CUSTOM_FLOOR_NOTE =
  "Text outside these fields only gets the fast detection selected above.";

/** The JSON keys deep detection reads, counted by distinct name against the rule's limit. */
export function PiiModelFieldList({
  fields,
  level,
  readsAroundPatterns,
  onChange,
}: {
  fields: string[];
  level: "strict" | "custom";
  /** The rule reads only around its patterns, so no field means they are looked for everywhere. */
  readsAroundPatterns: boolean;
  onChange: (fields: string[]) => void;
}) {
  const floorNote = level === "custom" ? PII_FIELDS_CUSTOM_FLOOR_NOTE : PII_FIELDS_FLOOR_NOTE;
  const allTextNote = readsAroundPatterns
    ? "With no fields, deep detection looks for the patterns below in all text."
    : "With no fields, deep detection reads all text.";
  const names = validPiiFields(fields).length;

  return (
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
        patterns={fields}
        onChange={onChange}
        errorOf={piiFieldError}
        placeholder="user_name"
        label="Deep detection field"
        removeLabel="deep detection field"
      />
      <Box>
        <Button
          size="xs"
          variant="ghost"
          disabled={names >= PII_FIELDS_MAX}
          onClick={() => onChange([...fields, ""])}
        >
          <Plus size={14} /> Add field
        </Button>
      </Box>
      {names >= PII_FIELDS_MAX && (
        <Text
          fontSize="xs"
          color={names > PII_FIELDS_MAX ? "red.fg" : "fg.muted"}
          data-testid="pii-fields-limit"
        >
          A rule holds at most {PII_FIELDS_MAX} fields.
        </Text>
      )}
      <Text fontSize="xs" color="fg.muted" data-testid="pii-fields-note">
        {names > 0 ? floorNote : allTextNote}
      </Text>
    </VStack>
  );
}
