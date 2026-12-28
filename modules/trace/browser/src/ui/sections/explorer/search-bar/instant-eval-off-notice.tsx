import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { INSTANT_EVALS_SETTINGS_HREF } from "@langwatch/instant-eval-client";
import { Sparkles } from "lucide-react";
import type React from "react";

import { useFilterStore } from "../../../../behavior/explorer.store.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import { useInstantEvalAccess } from "../../../../features/instant-eval/behavior/use-instant-eval-access.ts";

/** Why the sentence was searched rather than judged. */
const SEARCHED_NOT_JUDGED =
  "That reads like an Instant Eval, but Instant Evals are off for your organization, so it was searched rather than judged.";

/**
 * What each reader the switch is offered to can do about it: an admin turns them on in Settings,
 * anyone else asks one. Other offers (a plan, a license) are told by the eval popover instead, so
 * this strip shows for these two only.
 */
const NEXT_STEP: Readonly<Record<"enable" | "ask_admin", string>> = {
  enable: "",
  ask_admin: " Ask an organization admin to turn them on.",
};

function isSwitchOffer(offer: string | undefined): offer is keyof typeof NEXT_STEP {
  return offer !== undefined && Object.hasOwn(NEXT_STEP, offer);
}

/**
 * The strip under the bar after a sentence that would have been an Instant Eval was searched
 * because they are off (bug B8): why it was not judged, and where the switch is.
 * Spec: specs/traces-v2/instant-eval-search.feature
 */
export const InstantEvalOffNotice: React.FC = () => {
  const { project } = useOrganizationTeamProject();
  // The read the search bar already made, answered from the same cache.
  const { isAvailable, optInOffer } = useInstantEvalAccess({ projectId: project?.id });
  const queryText = useFilterStore((s) => s.queryText);
  const notice = useFilterStore((s) => s.instantEvalOffNotice);

  // The strip speaks only for the query in the bar, and only while Instant Evals are still off.
  const isAboutThisQuery = notice?.projectId === project?.id && notice?.query === queryText;
  if (!notice || !isAboutThisQuery || isAvailable || !isSwitchOffer(optInOffer)) return null;

  return (
    <HStack
      as="output"
      gap={2}
      paddingX={3}
      paddingY={1.5}
      borderBottomWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
      data-testid="instant-eval-off-notice"
    >
      <Sparkles size={11} />
      <Text textStyle="xs" color="fg.muted" flex={1}>
        {SEARCHED_NOT_JUDGED}
        {NEXT_STEP[optInOffer]}
      </Text>
      {optInOffer === "enable" && (
        <Button asChild size="2xs" variant="outline">
          <RoutedLink href={INSTANT_EVALS_SETTINGS_HREF} target="_blank" rel="noopener noreferrer">
            Turn on Instant Evals
          </RoutedLink>
        </Button>
      )}
    </HStack>
  );
};
