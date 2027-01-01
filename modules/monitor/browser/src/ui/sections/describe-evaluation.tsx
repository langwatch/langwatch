import { AISparklesLoader } from "@langwatch/design-system/ai-sparkles-loader";
import { Card } from "@langwatch/design-system/card";
import {
  Box,
  Button,
  Field,
  HStack,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { EVALUATOR_PROPOSAL_DESCRIPTION_MAX } from "@langwatch/evaluator-contract";
/**
 * The start page's question: the member says what to look for, Langy proposes the
 * evaluation and the editor opens on it, unsaved, for the member to check and try.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { Sparkles } from "lucide-react";
import { useState } from "react";

import {
  useEvaluatorSuggestions,
  type useProposeEvaluation,
} from "../../behavior/use-evaluator-templates.ts";
import {
  holdDescription,
  holdProposal,
  newHandoffId,
} from "../../model/evaluation-proposal-handoff.ts";
import { canAskAgain } from "../../model/langy-retry.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  describedHrefOf,
  proposalEditorHrefOf,
  START_QUESTION,
} from "../../model/online-evaluation-templates.ts";

/** What the box offers until the project's own traces have suggested something. */
const EXAMPLES = [
  "User frustration",
  "Check that a tool was called",
  "The agent refused to help when it could",
];

const DESCRIPTION_MIN = 3;

/** What stops the description being sent, in the member's words. */
function descriptionIssueOf(description: string): string | undefined {
  if (description.length < DESCRIPTION_MIN) {
    return `Write at least ${DESCRIPTION_MIN} characters so Langy knows what to look for.`;
  }
  if (description.length > EVALUATOR_PROPOSAL_DESCRIPTION_MAX) {
    return `Keep it to ${EVALUATOR_PROPOSAL_DESCRIPTION_MAX} characters or fewer.`;
  }
  return undefined;
}

export function DescribeEvaluation({
  projectId,
  listHref,
  text,
  onText,
  propose,
}: {
  projectId: string;
  listHref: string;
  /** What the member wrote, kept by the page while a category or a search hides the box. */
  text: string;
  onText: (text: string) => void;
  /** The request to Langy, kept by the page too, so its answer still opens the editor. */
  propose: ReturnType<typeof useProposeEvaluation>;
}) {
  const host = useMonitorHost();
  const [hasAttempted, setHasAttempted] = useState(false);
  const [hasFocused, setHasFocused] = useState(false);
  const suggestions = useEvaluatorSuggestions({
    projectId,
    enabled: hasFocused && host.hasPermission("traces:view"),
  });
  const examples = suggestions?.length ? suggestions : EXAMPLES;
  const description = text.trim();
  const issue = descriptionIssueOf(description);
  const shownIssue = hasAttempted ? issue : undefined;

  const edit = (next: string) => {
    onText(next);
    setHasAttempted(false);
    if (propose.isError) propose.reset();
  };

  const submit = () => {
    if (propose.isPending) return;
    setHasAttempted(true);
    if (issue) return;
    // Names the words in the address, so Back from the editor finds them.
    const { draft } = host.route().query;
    const draftId = draft ?? newHandoffId();
    holdDescription({ id: draftId, projectId, words: text });
    if (!draft) host.navigate(describedHrefOf({ listHref, draftId }));
    propose.mutate(
      { projectId, description },
      {
        onSuccess: (proposal) =>
          host.navigate(proposalEditorHrefOf({ listHref, proposalId: holdProposal(proposal) })),
      },
    );
  };

  return (
    <VStack
      align="stretch"
      gap={3.5}
      width="full"
      maxWidth="720px"
      marginX="auto"
      paddingTop={6}
      paddingBottom={4}
      data-testid="describe-it"
    >
      <Text as="h2" textStyle="xl" fontWeight="medium" letterSpacing="-0.015em" textAlign="center">
        {START_QUESTION}
      </Text>
      <Field.Root invalid={!!shownIssue}>
        <Textarea
          value={text}
          onChange={(event) => edit(event.target.value)}
          onFocus={() => setHasFocused(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
          }}
          placeholder="For example: flag replies that ignore what the user asked"
          minHeight="104px"
          fontSize="md"
          lineHeight="24px"
          paddingX={4}
          paddingY={3.5}
          borderRadius="lg"
          boxShadow="xs"
          maxLength={EVALUATOR_PROPOSAL_DESCRIPTION_MAX}
          aria-label={START_QUESTION}
          data-testid="describe-text"
        />
        {shownIssue && <Field.ErrorText>{shownIssue}</Field.ErrorText>}
      </Field.Root>
      <HStack gap={3} align="flex-start">
        <HStack gap={2} flexWrap="wrap" flex={1} minWidth={0} data-testid="describe-examples">
          {examples.map((example) => (
            <Button
              key={example}
              size="xs"
              variant="outline"
              borderRadius="full"
              fontWeight="normal"
              onClick={() => edit(example)}
            >
              {example}
            </Button>
          ))}
        </HStack>
        <Button
          size="sm"
          colorPalette="orange"
          onClick={submit}
          loading={propose.isPending}
          data-testid="describe-propose"
        >
          <Sparkles size={14} aria-hidden /> Propose it
        </Button>
      </HStack>
      {propose.isPending && (
        <Card padding="sm" data-testid="describe-proposing">
          <HStack gap={3}>
            <AISparklesLoader size={20} color="orange.500" />
            <Text textStyle="sm" fontWeight="medium">
              Langy is proposing it
            </Text>
          </HStack>
        </Card>
      )}
      {propose.isError && (
        <Box data-testid="describe-failed">
          <HandledErrorAlert
            error={propose.error}
            {...(canAskAgain(propose.error) ? { onRetry: submit } : {})}
          />
        </Box>
      )}
    </VStack>
  );
}
