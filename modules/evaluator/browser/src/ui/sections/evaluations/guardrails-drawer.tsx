import { setFlowCallbacks, useDrawer } from "@langwatch/browser-host/drawer";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { Link } from "@langwatch/browser-host/link";
import { Banner } from "@langwatch/design-system/banner";
import { CodePreview } from "@langwatch/design-system/code-preview";
import { Drawer } from "@langwatch/design-system/drawer";
import { HorizontalFormControl } from "@langwatch/design-system/horizontal-form-control";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { langwatchEndpoint } from "@langwatch/design-system/langwatch-endpoint-env";
import { Box, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  type GuardrailEvaluator,
  type GuardrailLanguage,
  guardrailSnippetOf,
  guardrailVariablesOf,
  readsStoredResults,
} from "../../../model/evaluations/guardrail-snippets.ts";
import { EvaluatorSelectionBox } from "../../elements/evaluations/evaluator-selection-box.tsx";

export type GuardrailsDrawerProps = {
  open?: boolean;
  onClose?: () => void;
};

/**
 * Drawer for setting up guardrails.
 * Shows evaluator selection, then displays code integration after selection.
 */
// Module-level state to persist across drawer navigation (component unmounts/remounts)
let guardrailsDrawerState: {
  selectedEvaluator: GuardrailEvaluator | null;
  activeLanguage: GuardrailLanguage;
} | null = null;

/** Clear persisted drawer state (for testing) */
export const clearGuardrailsDrawerState = () => {
  guardrailsDrawerState = null;
};

export function GuardrailsDrawer(props: GuardrailsDrawerProps) {
  const { closeDrawer, openDrawer, goBack } = useDrawer();

  const onClose = props.onClose ?? closeDrawer;
  const isOpen = props.open !== false && props.open !== undefined;

  // Initialize from persisted state or defaults
  const [selectedEvaluator, setSelectedEvaluator] = useState<GuardrailEvaluator | null>(
    () => guardrailsDrawerState?.selectedEvaluator ?? null,
  );
  const [activeLanguage, setActiveLanguage] = useState<GuardrailLanguage>(
    () => guardrailsDrawerState?.activeLanguage ?? "python-async",
  );

  // Track previous open state to reset form when drawer opens fresh (no persisted state)
  // This effect must run BEFORE the persist effect to check the state before it's updated
  const prevIsOpenRef = useRef(isOpen);
  useEffect(() => {
    // If drawer is opening (was closed, now open) and there's no persisted state, reset form
    if (!prevIsOpenRef.current && isOpen && !guardrailsDrawerState) {
      setSelectedEvaluator(null);
      setActiveLanguage("python-async");
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen]);

  // Persist state changes to module-level storage
  useEffect(() => {
    if (isOpen) {
      guardrailsDrawerState = { selectedEvaluator, activeLanguage };
    }
  }, [isOpen, selectedEvaluator, activeLanguage]);

  // Clear persisted state when drawer truly closes (via close button, not navigation)
  const handleClose = () => {
    guardrailsDrawerState = null;
    onClose();
  };

  const handleSelectEvaluator = () => {
    // Set flow callback for evaluator selection
    setFlowCallbacks("evaluatorList", {
      onSelect: (evaluator: GuardrailEvaluator) => {
        setSelectedEvaluator(evaluator);
        // Also update persisted state immediately
        guardrailsDrawerState = {
          selectedEvaluator: evaluator,
          activeLanguage,
        };
        // Navigate back to guardrails drawer after selection
        goBack();
      },
    });
    openDrawer("evaluatorList", {});
  };

  const flags = useUiFlags();
  const editorOn = flags.flag(FrontendFlags.release_online_evaluations_editor) === true;
  // The evaluate route reads a thread only for guardrails that block what was not judged.
  const blocksUnjudged = flags.flag(FrontendFlags.release_guardrails_block_unjudged) === true;
  // Such a guardrail blocks a call that leaves out a variable, with the editor off too.
  const namesVariables = editorOn || blocksUnjudged;
  const { variables, hasThread } =
    namesVariables && selectedEvaluator
      ? guardrailVariablesOf(selectedEvaluator, { sendsTurns: !blocksUnjudged })
      : { variables: ["input"], hasThread: false };
  const cannotGuard =
    namesVariables && selectedEvaluator !== null && readsStoredResults(selectedEvaluator);
  const code = guardrailSnippetOf({
    language: activeLanguage,
    // A bare slug is read as a monitor slug; saved evaluators answer under evaluators/.
    slug: `evaluators/${selectedEvaluator?.slug ?? "your-evaluator-slug"}`,
    name: selectedEvaluator?.name ?? "My Guardrail",
    variables,
    hasThread,
    endpoint: langwatchEndpoint(),
  });
  const highlighted = activeLanguage === "python-async" ? "python" : activeLanguage;

  // Settings are global (org-scoped), not project-scoped — prefixing
  // with the project slug yields a 404. The API key lives on the
  // API Keys tab of the global Settings area.
  const apiKeyLink = "/settings/api-keys";

  return (
    <Drawer
      open={isOpen}
      onClose={handleClose}
      size="lg"
      title="New Guardrail"
      footer={{ cancel: { label: "Close", onClick: handleClose } }}
    >
      <VStack gap={0} align="stretch">
        {/* Evaluator Selection */}
        <HorizontalFormControl label="Evaluator" helper="Select an evaluator to use as a guardrail">
          <EvaluatorSelectionBox
            selectedEvaluator={selectedEvaluator}
            onSelectClick={handleSelectEvaluator}
            placeholder="Select Evaluator"
            showSlug={true}
          />
        </HorizontalFormControl>

        {cannotGuard && (
          <Box paddingTop={5}>
            <Banner status="warning" title="This evaluator cannot be a guardrail">
              It reads results LangWatch has already stored, so it cannot judge a request while it
              waits. Choose a code, decision model, LLM judge or guardrail evaluator instead.
            </Banner>
          </Box>
        )}

        {/* Code Integration - only shown when evaluator is selected */}
        {selectedEvaluator && !cannotGuard && (
          <HorizontalFormControl
            label="Integration Code"
            helper="Use the code below to integrate this guardrail into your application"
            direction="vertical"
            align="start"
            labelProps={{
              paddingLeft: 0,
            }}
          >
            <VStack align="stretch" gap={4} width="full">
              <NativeSelect.Root width="170px">
                <NativeSelect.Field
                  value={activeLanguage}
                  onChange={(e) => setActiveLanguage(e.target.value as GuardrailLanguage)}
                >
                  <option value="python-async">Python (async)</option>
                  <option value="python">Python</option>
                  <option value="typescript">TypeScript</option>
                  <option value="go">Go</option>
                  <option value="bash">cURL</option>
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>

              <Box borderRadius="md" overflow="hidden" width="full">
                <CodePreview code={code} language={highlighted} />
              </Box>

              <Text fontSize="sm" color="fg.muted">
                Set the <InlineCode>LANGWATCH_API_KEY</InlineCode> environment variable with your
                API key.{" "}
                <Link
                  href={apiKeyLink}
                  color="blue.fg"
                  display="inline-flex"
                  alignItems="center"
                  gap={1}
                >
                  Find your API key <ExternalLink size={12} />
                </Link>
              </Text>
              <Text fontSize="sm" color="fg.muted">
                Learn more about running guardrails in our{" "}
                <Link
                  href="https://langwatch.ai/docs/evaluations/guardrails/overview"
                  color="blue.fg"
                  display="inline-flex"
                  alignItems="center"
                  gap={1}
                  target="_blank"
                >
                  documentation <ExternalLink size={12} />
                </Link>
              </Text>
            </VStack>
          </HorizontalFormControl>
        )}
      </VStack>
    </Drawer>
  );
}
