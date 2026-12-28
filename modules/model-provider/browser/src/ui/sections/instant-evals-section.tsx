/**
 * Instant Evals: the organization's own switch, beside the Default models it runs on. It throws
 * the search bar popover's own `instantEval.enable` (bug B8: that popover was the only door).
 * Anyone who may not throw it sees the state and who decides.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Button, HStack, Link, Text, VStack } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { SectionTitle } from "@langwatch/design-system/typography";
import {
  instantEvalClient,
  INSTANT_EVALS_COST_NOTE,
  WHERE_THE_JUDGED_TEXT_GOES,
  WHERE_THE_JUDGED_TEXT_GOES_HREF,
} from "@langwatch/instant-eval-client";
import { useEffect, useRef, useState } from "react";

import type { ModelProviderInstantEvalAccess } from "../../behavior/model-provider-api.ts";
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
/** What the switch stops, and what it doesn't: it is Instant Evals' consent, not evaluators'. */
const TURN_OFF_BODY = [
  "Nobody in your organization can run an Instant Eval on LangWatch's model until an admin turns them on again. A project with its own decision model keeps judging with it.",
  "Online evaluations and evaluators that use LangWatch's model keep running; pause them or choose another model to stop those too.",
  "Runs already judged are kept, but can't be opened until Instant Evals are on again.",
];

/** Nothing until the access read answers, so the switch never flickers; a failed read: Retry. */
export function InstantEvalsSection({ projectId }: { projectId: string }) {
  // Instant Eval's own derived client: the read Default models makes, from the same cache.
  const access = instantEvalClient.instantEval.access.useQuery({ projectId });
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
  const utils = instantEvalClient.useUtils();
  const enable = instantEvalClient.instantEval.enable.useMutation();
  const disable = instantEvalClient.instantEval.disable.useMutation();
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
            <Link asChild color="inherit" textDecoration="underline">
              <RoutedLink
                href={WHERE_THE_JUDGED_TEXT_GOES_HREF}
                target="_blank"
                rel="noopener noreferrer"
              >
                Read more
              </RoutedLink>
            </Link>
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
        description={
          <VStack gap={3} align="start">
            {TURN_OFF_BODY.map((paragraph) => (
              <Text key={paragraph}>{paragraph}</Text>
            ))}
          </VStack>
        }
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
