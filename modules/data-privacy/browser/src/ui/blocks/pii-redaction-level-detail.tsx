import type { PiiLevel } from "@langwatch/data-privacy-contract";
import { Card } from "@langwatch/design-system/card";
import { Badge, HStack, Text, VStack } from "@langwatch/design-system/primitives";

import {
  ESSENTIAL_MISSES,
  organizationPiiLevel,
  PII_REDACTION_MODEL_NAME,
  type PiiRedactionModel,
  stoppedUntilOf,
} from "../../model/pii-redaction-level-offer.ts";
import { PiiRedactionExample } from "../elements/pii-redaction-example.tsx";
import { PiiRedactionModelPrice } from "../elements/pii-redaction-model-price.tsx";

/** What Strict masks, or while the monthly limit stopped its model, what is masked meanwhile. */
function strictDetailOf({
  model,
  readsAroundPatterns,
}: {
  model: PiiRedactionModel;
  readsAroundPatterns: boolean | undefined;
}): string {
  const until = stoppedUntilOf(model);
  if (!until) return "Names and street addresses are masked too.";
  if (readsAroundPatterns === undefined) return `From ${until}, Strict stores this:`;
  const meanwhile = readsAroundPatterns
    ? "only likely names near the patterns are masked"
    : "our rule-based detector masks names and places, and misses more of them";
  return `Until ${until}, ${meanwhile}. After that, Strict stores this:`;
}

/** In the rule drawer: what the rule's level runs, Strict's price, and what it stores. */
export function PiiRedactionLevelDetail({
  level,
  model,
  readsAroundPatterns,
}: {
  level: PiiLevel;
  model: PiiRedactionModel;
  /** Around patterns, likely names stay masked while stopped; undefined for an inherited level. */
  readsAroundPatterns?: boolean | undefined;
}) {
  const shown = organizationPiiLevel(level);
  if (!shown) return null;
  return (
    <VStack align="stretch" gap={2}>
      <HStack gap={2} wrap="wrap">
        <Text fontSize="xs" color="fg.muted">
          Runs
        </Text>
        {shown === "strict" ? (
          <>
            <Badge size="sm" variant="subtle" colorPalette="green">
              {PII_REDACTION_MODEL_NAME}
            </Badge>
            <PiiRedactionModelPrice model={model} />
          </>
        ) : (
          <Badge size="sm" variant="subtle" colorPalette="gray">
            Standard detection · included
          </Badge>
        )}
      </HStack>
      <Text fontSize="xs" color="fg.muted">
        {shown === "strict"
          ? strictDetailOf({ model, readsAroundPatterns })
          : `${ESSENTIAL_MISSES}. Strict does.`}
      </Text>
      <Card variant="nested" padding="sm">
        <PiiRedactionExample level={shown} />
      </Card>
    </VStack>
  );
}
