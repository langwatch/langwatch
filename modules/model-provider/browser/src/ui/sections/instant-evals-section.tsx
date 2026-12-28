/**
 * Instant Evals: the organization's own switch, beside the Default models it runs on. It throws
 * the search bar popover's own `instantEval.enable` (bug B8: that popover was the only door).
 * Anyone who may not throw it sees the state and who decides.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { SectionTitle } from "@langwatch/design-system/typography";
import {
  INSTANT_EVALS_COST_NOTE,
  WHERE_THE_JUDGED_TEXT_GOES,
  WHERE_THE_JUDGED_TEXT_GOES_HREF,
} from "@langwatch/instant-eval-client";
import { useEffect, useRef, useState } from "react";

import {
  modelProviderApi,
  type ModelProviderInstantEvalAccess,
} from "../../behavior/model-provider-api.ts";
import {
  INSTANT_EVALS_CONTACT_US_HREF,
  instantEvalsSwitchState,
} from "../../model/instant-evals-switch.ts";
import { useModelProviderHost } from "../../model/model-provider-host.ts";

/** The anchor the search bar's hint links to. */
export const INSTANT_EVALS_SECTION_ID = "instant-evals";

/** What an Instant Eval does, in the words the search bar's Enterprise lock uses. */
const WHAT_IT_DOES =
  "Ask your traces a question in plain language and keep only the results that answer it.";

const TURN_ON_TITLE = "Turn on Instant Evals for your organization";
const TURN_OFF_TITLE = "Turn off Instant Evals for your organization?";
const TURN_OFF_BODY =
  "LangWatch's model stops judging for every project in your organization until an admin turns Instant Evals on again. A project with its own decision model keeps judging with it. Results already judged stay.";

/** Nothing until the access read answers, so the switch never flickers; a failed read: Retry. */
export function InstantEvalsSection({ projectId }: { projectId: string }) {
  // The read Default models already makes, so it is answered from the same cache.
  const access = modelProviderApi.instantEval.access.useQuery(
    { projectId },
    { staleTime: 5 * 60 * 1000 },
  );
  if (!access.data) {
    if (!access.isError) return null;
    return (
      <HStack gap={3} data-testid="instant-evals-section-error">
        <SectionTitle>Instant Evals</SectionTitle>
        <Text textStyle="body" color="fg.muted">
          Couldn't load the Instant Evals switch.
        </Text>
        <Button size="xs" variant="outline" onClick={() => void access.refetch()}>
          Retry
        </Button>
      </HStack>
    );
  }
  return <InstantEvalsCard projectId={projectId} access={access.data} />;
}

function InstantEvalsCard({
  projectId,
  access,
}: {
  projectId: string;
  access: ModelProviderInstantEvalAccess;
}) {
  const host = useModelProviderHost();
  const utils = modelProviderApi.useUtils();
  const enable = modelProviderApi.instantEval.enable.useMutation();
  const disable = modelProviderApi.instantEval.disable.useMutation();
  const [confirming, setConfirming] = useState<"on" | "off" | null>(null);
  const sectionRef = useScrolledToWhenLinked();

  const state = instantEvalsSwitchState(access);
  const isSaving = enable.isPending || disable.isPending;

  const confirm = async () => {
    const turningOn = confirming === "on";
    try {
      const next = await (turningOn ? enable : disable).mutateAsync({ projectId });
      utils.instantEval.access.setData({ projectId }, next);
    } catch (error) {
      // The change may have landed before the failure, so read the switch again either way.
      void utils.instantEval.access.invalidate();
      host.failed({
        error,
        fallbackTitle: turningOn
          ? "Couldn't turn on Instant Evals"
          : "Couldn't turn off Instant Evals",
      });
      return;
    }
    setConfirming(null);
    // Default models lists LangWatch Instant (preview) by the same read.
    await utils.instantEval.access.invalidate();
    host.succeeded({
      title: turningOn
        ? "Instant Evals are on for your organization"
        : "Instant Evals are off for your organization",
    });
  };

  return (
    <VStack
      ref={sectionRef}
      id={INSTANT_EVALS_SECTION_ID}
      align="stretch"
      gap={3}
      data-testid="instant-evals-section"
    >
      <HStack justify="space-between" align="start" gap={6}>
        <VStack align="start" gap={1}>
          <SectionTitle>Instant Evals</SectionTitle>
          <Text textStyle="body" color="fg.muted">
            {WHAT_IT_DOES} The switch covers every project in your organization.
          </Text>
        </VStack>
        <HStack gap={2} flexShrink={0}>
          <Text as="span" textStyle="body" color="fg.muted" aria-hidden>
            {state.isOn ? "On" : "Off"}
          </Text>
          {/* No label child: Chakra would name the input by it, and "Off" names nothing. */}
          <Switch
            checked={state.isOn}
            disabled={!state.canChange || isSaving}
            onCheckedChange={({ checked }) => setConfirming(checked ? "on" : "off")}
            inputProps={{ "aria-label": "Instant Evals for your organization" }}
          />
        </HStack>
      </HStack>
      {state.note && (
        <Text textStyle="body" color="fg.muted" data-testid="instant-evals-note">
          {state.note}{" "}
          {state.contactUs && (
            <RoutedLink href={INSTANT_EVALS_CONTACT_US_HREF}>Contact us</RoutedLink>
          )}
        </Text>
      )}
      <ConfirmDialog
        open={confirming === "on"}
        onClose={() => setConfirming(null)}
        title={TURN_ON_TITLE}
        confirmLabel="Enable"
        tone="default"
        loading={enable.isPending}
        onConfirm={() => void confirm()}
        description={
          <VStack gap={3} align="start">
            <Text>{WHERE_THE_JUDGED_TEXT_GOES}</Text>
            <Text>Enable turns this on for every project in your organization.</Text>
            <Text color="fg.muted">{INSTANT_EVALS_COST_NOTE}</Text>
            <RoutedLink
              href={WHERE_THE_JUDGED_TEXT_GOES_HREF}
              target="_blank"
              rel="noopener noreferrer"
            >
              Read more
            </RoutedLink>
          </VStack>
        }
      />
      <ConfirmDialog
        open={confirming === "off"}
        onClose={() => setConfirming(null)}
        title={TURN_OFF_TITLE}
        confirmLabel="Turn off"
        tone="danger"
        loading={disable.isPending}
        onConfirm={() => void confirm()}
        description={TURN_OFF_BODY}
      />
    </VStack>
  );
}

/**
 * The search bar's hint links here by anchor; the page renders the section only once the access
 * read answers, so the browser's own jump to the anchor has already missed it.
 */
function useScrolledToWhenLinked() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.location.hash !== `#${INSTANT_EVALS_SECTION_ID}`) return;
    ref.current?.scrollIntoView?.({ block: "start" });
  }, []);
  return ref;
}
