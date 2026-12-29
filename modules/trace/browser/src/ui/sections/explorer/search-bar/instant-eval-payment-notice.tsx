import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { Sparkles } from "lucide-react";
import type React from "react";

import { useFilterStore } from "../../../../behavior/explorer.store.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import { useInstantEvalAccess } from "../../../../features/instant-eval/behavior/use-instant-eval-access.ts";
import { UPGRADE_HREF } from "../instant-eval-refusal-popover.tsx";

/** Why the sentence was searched rather than judged. */
export const SEARCHED_NOT_JUDGED =
  "That reads like an Instant Eval, but your free allowance is used up, so it was searched instead.";

/**
 * The one-line strip under the bar after a would-be Instant Eval was searched because the free
 * allowance is used and nothing can be charged (bug B8). Other reasons are the popover's.
 * Spec: specs/traces-v2/instant-eval-search.feature
 */
export const InstantEvalPaymentNotice: React.FC = () => {
  const { project } = useOrganizationTeamProject();
  // The read the search bar already made, answered from the same cache.
  const { isAvailable, optInOffer } = useInstantEvalAccess({ projectId: project?.id });
  const queryText = useFilterStore((s) => s.queryText);
  const notice = useFilterStore((s) => s.instantEvalPaymentNotice);

  // The strip speaks only for the query in the bar, and only while payment is still missing.
  const isAboutThisQuery = notice?.projectId === project?.id && notice?.query === queryText;
  const isUnpaid = !isAvailable && optInOffer === "payment_required";
  if (!notice || !isAboutThisQuery || !isUnpaid) return null;

  return (
    <HStack
      as="output"
      gap={2}
      paddingX={3}
      paddingY={1.5}
      borderBottomWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
      data-testid="instant-eval-payment-notice"
    >
      <Sparkles size={11} />
      <Text textStyle="xs" color="fg.muted" flex={1} truncate>
        {SEARCHED_NOT_JUDGED}
      </Text>
      <Button asChild size="2xs" variant="outline">
        <RoutedLink href={UPGRADE_HREF}>Plan & billing</RoutedLink>
      </Button>
    </HStack>
  );
};
