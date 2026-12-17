import { Card } from "@langwatch/design-system/card";
import { Dialog } from "@langwatch/design-system/dialog";
/**
 * Connect an AI provider on the way into the product: one row of marks, one
 * focused connect panel, and a quiet "Skip Guided Tour" link that asks once.
 */
import { LogoIcon } from "@langwatch/design-system/logo-icon";
import { Box, chakra, Flex, Text } from "@langwatch/design-system/primitives";
import { modelProviderIcons } from "@langwatch/design-system/provider-icons";
import { useEffect, useMemo, useState } from "react";
import { useAnalytics } from "react-contextual-analytics";

import { LentEditModelProviderForm } from "../../../../behavior/lent-edit-model-provider-form.tsx";
import { useFrozenOnceTyped } from "../../behavior/use-frozen-once-typed.ts";
import { useGuidedProviderConnect } from "../../behavior/use-guided-provider-connect.ts";
import { providerSegments, SKIP_TOUR_COPY } from "../../model/copy.ts";
import { guidedProvidersFor } from "../../model/guided-providers.ts";
import { LangwatchModelsPanel } from "./langwatch-models-panel.tsx";
import { ProviderChip } from "./provider-chip.tsx";
import { TakeoverRow } from "./takeover-row.tsx";
import { Typewriter } from "./typewriter.tsx";

/** The selection id of the LangWatch entry; no registry provider uses it. */
const LANGWATCH_ID = "langwatch";

export function ProviderScreen({
  picksCount,
  organizationId,
  projectId,
  modelsOffered = false,
  onlyModels = false,
  fading,
  onConnected,
  onSkip,
  onSkipFailed,
  onContinueFailed,
}: {
  picksCount: number;
  organizationId: string;
  projectId: string | undefined;
  /** LangWatch is offered as the first mark; frozen once the line has typed. */
  modelsOffered?: boolean;
  /** Models is the only pick: with LangWatch offered, the step shows LangWatch alone. */
  onlyModels?: boolean;
  fading: boolean;
  onConnected: (connected: { provider: string; model: string }) => void;
  onSkip: () => void;
  /** The skip could not be recorded; the reader stays on this screen. */
  onSkipFailed?: (error: unknown) => void;
  /** Continuing with LangWatch could not be recorded; the reader stays on this screen. */
  onContinueFailed?: (error: unknown) => void;
}) {
  const { emit } = useAnalytics();
  const [typed, setTyped] = useState(false);
  const providers = useMemo(() => guidedProvidersFor(), []);
  const [pickedId, setSelectedId] = useState<string | undefined>(undefined);
  const offered = useFrozenOnceTyped({ value: modelsOffered });
  const langwatchOffered = offered.current;
  // Someone who came only for Models sees LangWatch alone: no key, no provider form.
  const modelsOnly = onlyModels && langwatchOffered;
  // Codex stays the default otherwise, even when LangWatch is offered: it cannot chat for Langy.
  const selectedId = modelsOnly ? LANGWATCH_ID : (pickedId ?? providers[0]?.id);
  const selected = providers.find((p) => p.id === selectedId) ?? providers[0];
  const langwatchSelected = langwatchOffered && selectedId === LANGWATCH_ID;
  const [continuing, setContinuing] = useState(false);
  const [confirmSkip, setConfirmSkip] = useState(false);

  const { onSaved, skip } = useGuidedProviderConnect({
    organizationId,
    projectId,
    onConnected: (connected) => {
      const kind = providers.find((p) => p.registryKey === connected.provider)?.kind;
      emit("connected", "provider", { ...connected, kind });
      onConnected(connected);
    },
  });

  useEffect(() => {
    emit("viewed", "provider");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const headlineModelsOnly = onlyModels && modelsOffered;
  const segments = useMemo(
    () => providerSegments({ picksCount, modelsOnly: headlineModelsOnly }),
    [picksCount, headlineModelsOnly],
  );

  if (!selected) return null;

  const continueWithLangwatch = () => {
    emit("clicked", "continue_langwatch_models");
    setContinuing(true);
    skip()
      .then(onSkip)
      .catch((error: unknown) => {
        setContinuing(false);
        onContinueFailed?.(error);
      });
  };

  return (
    <TakeoverRow fading={fading} maxWidth={720}>
      <Box minH="68px" textStyle="takeoverPrompt" color="fg" data-testid="provider-line">
        <Typewriter
          segments={segments}
          speed={19}
          onDone={() => {
            setTyped(true);
            offered.freeze();
          }}
        />
      </Box>
      <Box
        mt={6}
        w="full"
        maxW="560px"
        transition="all 0.5s ease"
        opacity={typed ? 1 : 0}
        transform={typed ? "translateY(0)" : "translateY(12px)"}
        pointerEvents={typed ? "auto" : "none"}
        aria-hidden={!typed}
        data-testid="provider-connect"
      >
        {!modelsOnly && (
          <Flex as="fieldset" wrap="wrap" gap={2} aria-label="AI provider">
            {langwatchOffered && (
              <ProviderChip
                name="LangWatch"
                selected={langwatchSelected}
                disabled={continuing}
                mark={<LogoIcon height={16} />}
                onSelect={() => {
                  setSelectedId(LANGWATCH_ID);
                  emit("selected", "provider", { provider: LANGWATCH_ID });
                }}
              />
            )}
            {providers.map((provider) => (
              <ProviderChip
                key={provider.id}
                name={provider.name}
                selected={!langwatchSelected && provider.id === selected.id}
                disabled={continuing}
                mark={modelProviderIcons[provider.registryKey]}
                onSelect={() => {
                  setSelectedId(provider.id);
                  emit("selected", "provider", { provider: provider.id });
                }}
              />
            ))}
          </Flex>
        )}

        {langwatchSelected ? (
          <Box mt={5}>
            <LangwatchModelsPanel
              organizationId={organizationId}
              isSaving={continuing}
              modelsOnly={modelsOnly}
              onContinue={continueWithLangwatch}
            />
          </Box>
        ) : (
          <Box key={selected.id} mt={5}>
            <Card variant="emphasized" padding="lg" data-testid="provider-panel">
              <LentEditModelProviderForm
                providerKey={selected.registryKey}
                modelProviderId="new"
                organizationId={organizationId}
                projectId={projectId}
                guided
                onFailed={(failure) => emit("failed", "provider", failure)}
                onSaved={(saved) =>
                  onSaved(selected, saved).catch(() =>
                    emit("failed", "provider", {
                      provider: selected.registryKey,
                      code: "save_failed",
                    }),
                  )
                }
              />
            </Card>
          </Box>
        )}

        {!modelsOnly && (
          <Box mt={5} textAlign="center">
            <chakra.button
              type="button"
              onClick={() => {
                emit("clicked", "skip_tour");
                setConfirmSkip(true);
              }}
              textStyle="label"
              color="fg.subtle"
              cursor="pointer"
              _hover={{ color: "fg.muted" }}
            >
              {SKIP_TOUR_COPY.link}
            </chakra.button>
          </Box>
        )}
      </Box>

      <Dialog
        open={confirmSkip}
        onClose={() => setConfirmSkip(false)}
        title={SKIP_TOUR_COPY.title}
        size="sm"
        placement="center"
        ground="card"
        footerDivider
        cancelLabel={null}
        secondaryAction={{
          label: SKIP_TOUR_COPY.skip,
          onClick: () => {
            emit("confirmed", "skip_tour");
            setConfirmSkip(false);
            skip()
              .then(onSkip)
              .catch((error: unknown) => onSkipFailed?.(error));
          },
        }}
        primaryAction={{
          label: SKIP_TOUR_COPY.keep,
          tone: "neutral",
          onClick: () => {
            emit("confirmed", "kept_guide");
            setConfirmSkip(false);
          },
        }}
      >
        <Text textStyle="bodySm" color="fg.muted">
          {SKIP_TOUR_COPY.body}
        </Text>
      </Dialog>
    </TakeoverRow>
  );
}
