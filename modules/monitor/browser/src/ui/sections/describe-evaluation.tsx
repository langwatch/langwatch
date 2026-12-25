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
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
/**
 * Describe it: the member says what good or bad looks like, Langy proposes the evaluation and the
 * editor opens on it, unsaved, for the member to check and try before turning it on.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { Sparkles } from "lucide-react";
import { useState } from "react";

import { useProposeEvaluation } from "../../behavior/use-evaluator-templates.ts";
import {
  heldDescriptionOf,
  holdDescription,
  holdProposal,
} from "../../model/evaluation-proposal-handoff.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { proposalEditorHrefOf } from "../../model/online-evaluation-templates.ts";

const EXAMPLES = [
  "The agent made up an opening time or a price",
  "The user asked for a person and did not get one",
  "The agent said sorry, I cannot help, when it could",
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

/** Whether asking again could work: a provider's refusal or an invalid answer says it will not. */
function canRetry(error: unknown): boolean {
  return readHandledError(error)?.retryable ?? true;
}

export function DescribeEvaluation({
  projectId,
  listHref,
  draftId,
}: {
  projectId: string;
  listHref: string;
  /** The draft the address names, holding what the member wrote or searched before. */
  draftId: string | undefined;
}) {
  const host = useMonitorHost();
  const propose = useProposeEvaluation();
  const [text, setText] = useState(() =>
    draftId ? heldDescriptionOf({ id: draftId, projectId }) : "",
  );
  const [hasAttempted, setHasAttempted] = useState(false);
  const description = text.trim();
  const issue = descriptionIssueOf(description);
  const shownIssue = hasAttempted ? issue : undefined;

  const edit = (next: string) => {
    setText(next);
    if (draftId) holdDescription({ id: draftId, projectId, words: next });
    setHasAttempted(false);
    if (propose.isError) propose.reset();
  };

  const submit = () => {
    if (propose.isPending) return;
    setHasAttempted(true);
    if (issue) return;
    propose.mutate(
      { projectId, description },
      {
        onSuccess: (proposal) =>
          host.navigate(proposalEditorHrefOf({ listHref, proposalId: holdProposal(proposal) })),
      },
    );
  };

  return (
    <VStack align="center" width="full" paddingX={4} paddingY={11} data-testid="describe-it">
      <VStack align="stretch" gap={3.5} width="full" maxWidth="720px">
        <Text as="h2" textStyle="xl" fontWeight="medium" letterSpacing="-0.015em">
          Explain what good or bad looks like
        </Text>
        <Text textStyle="sm" color="fg.muted">
          Write it the way you would brief a new teammate. Langy proposes the evaluation and opens
          it in the editor for you to check.
        </Text>
        <Field.Root invalid={!!shownIssue}>
          <Textarea
            value={text}
            onChange={(event) => edit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
            }}
            placeholder="For example: flag chats where the agent made up a store opening time"
            minHeight="104px"
            fontSize="md"
            lineHeight="24px"
            paddingX={4}
            paddingY={3.5}
            borderRadius="lg"
            boxShadow="xs"
            maxLength={EVALUATOR_PROPOSAL_DESCRIPTION_MAX}
            aria-label="What good or bad looks like"
            data-testid="describe-text"
          />
          {shownIssue && <Field.ErrorText>{shownIssue}</Field.ErrorText>}
        </Field.Root>
        <HStack gap={2} flexWrap="wrap" textStyle="xs" color="fg.subtle">
          <Text as="span">Examples:</Text>
          {EXAMPLES.map((example) => (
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
        {propose.isPending && (
          <Card padding="sm" data-testid="describe-proposing">
            <HStack gap={3}>
              <AISparklesLoader size={20} color="orange.500" />
              <VStack align="stretch" gap={0}>
                <Text textStyle="sm" fontWeight="medium">
                  Langy is proposing it
                </Text>
                <Text textStyle="xs" color="fg.muted">
                  Picking what to read and wording the question.
                </Text>
              </VStack>
            </HStack>
          </Card>
        )}
        {propose.isError && (
          <Box data-testid="describe-failed">
            <HandledErrorAlert
              error={propose.error}
              {...(canRetry(propose.error) ? { onRetry: submit } : {})}
            />
          </Box>
        )}
        <HStack justify="flex-end">
          <Button
            colorPalette="orange"
            onClick={submit}
            loading={propose.isPending}
            data-testid="describe-propose"
          >
            <Sparkles size={14} aria-hidden /> Propose it
          </Button>
        </HStack>
      </VStack>
    </VStack>
  );
}
