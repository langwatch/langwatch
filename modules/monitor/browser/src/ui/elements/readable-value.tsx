import { JsonValuePreview } from "@langwatch/design-system/json-value-preview";
import { Text, VStack } from "@langwatch/design-system/primitives";

import { readableVariableOf, TURN_ROLE_WORDS } from "../../model/online-evaluation-test-row.ts";

/** One variable as a person reads it: a transcript's messages, a JSON tree, or its text. */
export function ReadableValue({ value }: { value: unknown }) {
  const readable = readableVariableOf(value);
  if (readable.kind === "json") {
    return <JsonValuePreview data={readable.data} maxHeight="200px" foldable />;
  }
  if (readable.kind === "text") {
    return (
      <Text textStyle="sm" whiteSpace="pre-wrap" wordBreak="break-word">
        {readable.text}
      </Text>
    );
  }
  return (
    <VStack align="stretch" gap={2} maxHeight="280px" overflowY="auto">
      {readable.turns.map((turn, index) => (
        <VStack key={index} align="stretch" gap={0.5}>
          <Text
            textStyle="2xs"
            fontWeight="semibold"
            color={turn.role === "error" ? "fg.error" : "fg.muted"}
          >
            {TURN_ROLE_WORDS[turn.role]}
          </Text>
          <Text textStyle="sm" whiteSpace="pre-wrap" wordBreak="break-word">
            {turn.text}
          </Text>
        </VStack>
      ))}
    </VStack>
  );
}
