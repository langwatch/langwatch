import { AISparklesLoader } from "@langwatch/design-system/ai-sparkles-loader";
import { Card } from "@langwatch/design-system/card";
import { Box, Button, HStack, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { EVALUATOR_PROPOSAL_DESCRIPTION_MAX } from "@langwatch/evaluator-contract";
/**
 * Describe it: the member says what good or bad looks like, Langy proposes the evaluation and the
 * editor opens on it, unsaved, for the member to check and try before turning it on.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { Sparkles } from "lucide-react";
import { useState } from "react";

import { useProposeEvaluation } from "../../behavior/use-evaluator-templates.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { proposalEditorHrefOf } from "../../model/online-evaluation-templates.ts";

const EXAMPLES = [
  "The agent made up an opening time or a price",
  "The user asked for a person and did not get one",
  "The agent said sorry, I cannot help, when it could",
];

export function DescribeEvaluation({
  projectId,
  listHref,
  initial,
}: {
  projectId: string;
  listHref: string;
  /** What the search typed when the member came here from the gallery. */
  initial: string;
}) {
  const host = useMonitorHost();
  const propose = useProposeEvaluation();
  const [text, setText] = useState(initial);
  const description = text.trim();
  const canPropose =
    description.length >= 3 &&
    description.length <= EVALUATOR_PROPOSAL_DESCRIPTION_MAX &&
    !propose.isPending;

  const submit = () => {
    if (!canPropose) return;
    propose.mutate(
      { projectId, description },
      {
        onSuccess: (proposal) => host.navigate(proposalEditorHrefOf({ listHref, proposal })),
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
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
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
        <HStack gap={2} flexWrap="wrap" textStyle="xs" color="fg.subtle">
          <Text as="span">Examples:</Text>
          {EXAMPLES.map((example) => (
            <Button
              key={example}
              size="xs"
              variant="outline"
              borderRadius="full"
              fontWeight="normal"
              onClick={() => setText(example)}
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
                  Picking what to read, wording the question and the reasons it can fail.
                </Text>
              </VStack>
            </HStack>
          </Card>
        )}
        {propose.isError && (
          <Box data-testid="describe-failed">
            <HandledErrorAlert error={propose.error} onRetry={submit} />
          </Box>
        )}
        <HStack justify="flex-end">
          <Button
            colorPalette="orange"
            onClick={submit}
            disabled={!canPropose}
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
