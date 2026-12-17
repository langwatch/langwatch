/**
 * The LangWatch entry on the provider step: an information panel, not a connection. LangWatch's
 * models judge and redact, they do not chat, so Langy still needs a chat model, and continuing
 * only records the provider step as skipped. A Models-only pick sees just LangWatch.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { Card } from "@langwatch/design-system/card";
import { Box, Button, Flex, Text } from "@langwatch/design-system/primitives";
import { FREE_ALLOWANCE_LABEL, freeAllowanceText } from "@langwatch/instant-eval-client";

import { useFreeAllowance } from "../../behavior/use-free-allowance.ts";
import { LangWatchLogoTile } from "./langwatch-logo-tile.tsx";

export function LangwatchModelsPanel({
  organizationId,
  isSaving,
  modelsOnly = false,
  onContinue,
}: {
  organizationId: string;
  isSaving: boolean;
  /** Models was the only pick: no word of chat models, and a plain Continue. */
  modelsOnly?: boolean;
  onContinue: () => void;
}) {
  // Read only here, so nothing asks for it unless the person opens the LangWatch entry.
  const { allowance, isPending } = useFreeAllowance({ organizationId });
  const hasFreeLeft = allowance !== null && allowance.remainingUsd > 0;
  return (
    <Card variant="emphasized" padding="lg" data-testid="langwatch-models-panel">
      <Flex align="center" gap={3}>
        <LangWatchLogoTile />
        <Box minW={0}>
          <Text textStyle="takeoverCardTitle" color="fg">
            LangWatch
          </Text>
          <Text textStyle="takeoverCardBody" color="fg.muted">
            Our own judge, eval and PII models, no key needed
          </Text>
        </Box>
      </Flex>
      {isPending && <Box mt={4} h="20px" aria-hidden data-testid="langwatch-allowance-pending" />}
      {hasFreeLeft && (
        <Text mt={4} textStyle="bodySm" color="fg" data-testid="langwatch-allowance">
          {FREE_ALLOWANCE_LABEL}: {freeAllowanceText(allowance)}
        </Text>
      )}
      {!modelsOnly && (
        <Text mt={hasFreeLeft || isPending ? 2 : 4} textStyle="bodySm" color="fg.muted">
          <Text as="strong" color="fg" fontWeight="semibold">
            Langy still needs a chat model.
          </Text>{" "}
          These models judge and redact, they do not chat. Pick a provider above, or connect one
          later in Langy&apos;s panel.
        </Text>
      )}
      <Box mt={5}>
        <Button
          size="md"
          maxW="full"
          h="auto"
          py={2}
          whiteSpace="normal"
          textAlign="center"
          loading={isSaving}
          onClick={onContinue}
        >
          {modelsOnly ? "Continue" : "Continue without a chat model"}
        </Button>
      </Box>
    </Card>
  );
}
