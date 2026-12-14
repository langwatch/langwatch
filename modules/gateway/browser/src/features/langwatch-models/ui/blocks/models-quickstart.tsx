import { Card } from "@langwatch/design-system/card";
import { CodeTabs } from "@langwatch/design-system/code-tabs";
import { Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { LANGWATCH_MODELS_API_KEYS_PATH } from "@langwatch/gateway-contract";
import { useState } from "react";

import { Link } from "../../../../ui/elements/gateway-link.tsx";
import type { ModelsApiAvailability } from "../../behavior/use-models-api-enabled.ts";
import {
  quickstartEndpointOf,
  quickstartSnippetsOf,
  type QuickstartLanguage,
} from "../../model/quickstart-snippets.ts";

function Snippets({ gatewayBaseUrl }: { gatewayBaseUrl: string }) {
  const [language, setLanguage] = useState<QuickstartLanguage>("curl");
  const snippets = quickstartSnippetsOf({ endpoint: quickstartEndpointOf({ gatewayBaseUrl }) });
  return (
    <VStack align="stretch" gap={2}>
      <CodeTabs
        value={language}
        onValueChange={({ value }) => setLanguage(value)}
        items={snippets}
        label="Snippet language"
        testId="models-quickstart-tabs"
      />
      <Text fontSize="sm" color="fg.muted">
        Use a LangWatch API key made for one project, with permission to call models.{" "}
        <Link href={LANGWATCH_MODELS_API_KEYS_PATH}>API keys</Link>
      </Text>
    </VStack>
  );
}

/** The first call: one Decisions request. Without the models API there is one line and no key. */
export function ModelsQuickstart({ availability }: { availability: ModelsApiAvailability }) {
  return (
    <Card
      variant="panel"
      title="Make your first call"
      titleLevel={2}
      description="One request to LangWatch Instant."
      data-testid="models-quickstart"
    >
      {availability.state === "loading" && <Skeleton height="40" width="full" />}
      {availability.state === "not-enabled" && (
        <Text fontSize="sm" color="fg.muted">
          The models API is not enabled for this organization yet.
        </Text>
      )}
      {availability.state === "available" && (
        <Snippets gatewayBaseUrl={availability.gatewayBaseUrl} />
      )}
    </Card>
  );
}
