/**
 * Langy's ask for a model after a guided tour whose provider step was skipped, below the tour
 * card, with the panel's provider setup and a "Later". After LangWatch Models alone (they need no
 * provider) it only says what they are, and "Got it" puts the kickoff away.
 * @see specs/langy/langy-inline-model-setup.feature
 */
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";

import { LangyModelProviderSetup } from "../../../../../ui/sections/model-provider-setup.tsx";
import { useGuidedTour } from "../../../behavior/use-guided-tour.ts";

export const GUIDED_MODEL_PROMPT_LINE =
  "Now connect me to a model provider so I can integrate your app and start creating evals for you.";

export const GUIDED_MODELS_ONLY_LINE =
  "LangWatch Models are our own models for judging evals and redacting personal data. The Models page shows each one and what it is for.";

export function LangyGuidedModelPrompt({
  organizationId,
  modelsOnly = false,
  onComplete,
  onLater,
}: {
  /** The organization "Later" is recorded on; absent records nothing. */
  organizationId: string | null;
  /** Every pick was LangWatch Models: no provider is asked for. */
  modelsOnly?: boolean;
  onComplete: () => void;
  onLater: () => void;
}) {
  const putOff = useGuidedTour().usePutOffModelPrompt();
  return (
    <VStack data-testid="langy-guided-model-prompt" align="stretch" gap={3}>
      <Text textStyle="sm" lineHeight="1.5" color="fg">
        {modelsOnly ? GUIDED_MODELS_ONLY_LINE : GUIDED_MODEL_PROMPT_LINE}
      </Text>
      <HStack>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            if (organizationId) putOff({ organizationId });
            onLater();
          }}
        >
          {modelsOnly ? "Got it" : "Later"}
        </Button>
      </HStack>
      {modelsOnly ? null : <LangyModelProviderSetup onComplete={onComplete} />}
    </VStack>
  );
}
