/**
 * The LangWatch entry on the provider step: an information panel, not a connection. LangWatch's
 * models judge and redact, they do not chat, so Langy still needs a chat model, and continuing
 * only records the provider step as skipped.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { Card } from "@langwatch/design-system/card";
import { LogoIcon } from "@langwatch/design-system/logo-icon";
import { Box, Button, Flex, Text } from "@langwatch/design-system/primitives";

import { useFreeEvalsAllowance } from "../../behavior/use-free-evals-allowance.ts";
import { allowanceLine } from "../../model/langwatch-allowance-text.ts";

export function LangwatchModelsPanel({
  organizationId,
  isSaving,
  onContinue,
}: {
  organizationId: string;
  isSaving: boolean;
  onContinue: () => void;
}) {
  // Read only here, so nothing asks for it unless the person opens the LangWatch entry.
  const line = allowanceLine(useFreeEvalsAllowance({ organizationId, enabled: true }));
  return (
    <Card variant="emphasized" padding="lg" data-testid="langwatch-models-panel">
      <Flex align="center" gap={3}>
        <Flex
          w="40px"
          h="40px"
          flexShrink={0}
          align="center"
          justify="center"
          borderRadius="12px"
          bg="orange.subtle"
        >
          <LogoIcon height={26} />
        </Flex>
        <Box minW={0}>
          <Text textStyle="takeoverCardTitle" color="fg">
            LangWatch
          </Text>
          <Text textStyle="takeoverCardBody" color="fg.muted">
            Our own judge, eval and PII models, no key needed
          </Text>
        </Box>
      </Flex>
      {line && (
        <Text mt={4} textStyle="bodySm" color="fg" data-testid="langwatch-allowance">
          {line}
        </Text>
      )}
      <Text mt={line ? 2 : 4} textStyle="bodySm" color="fg.muted">
        <Text as="strong" color="fg" fontWeight="semibold">
          Langy still needs a chat model.
        </Text>{" "}
        These models judge and redact, they do not chat. Pick a provider above, or connect one later
        in Langy&apos;s panel.
      </Text>
      <Box mt={5}>
        <Button
          size="md"
          maxW="full"
          h="auto"
          py={2}
          whiteSpace="normal"
          textAlign="center"
          disabled={isSaving}
          onClick={onContinue}
        >
          Continue without a chat model
        </Button>
      </Box>
    </Card>
  );
}
