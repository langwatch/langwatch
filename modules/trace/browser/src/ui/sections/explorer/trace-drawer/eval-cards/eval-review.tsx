import { Lent } from "@langwatch/browser-host/lent";
import { Box, Button, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { toaster } from "@langwatch/design-system/toaster";
import { EvaluationCorrectionFormToken } from "@langwatch/monitor-client";
import { useState } from "react";

import { useEvalReview } from "./use-eval-review.ts";
import type { EvalEntry } from "./utils.ts";

/** The foot of a result's card: who corrected it and to what, and the way to disagree with it. */
export function EvalReview({ eval_ }: { eval_: EvalEntry }) {
  const review = useEvalReview({ eval_ });
  const [isOpen, setIsOpen] = useState(false);
  if (!review.correctable && review.corrections.length === 0) return null;
  return (
    <Box
      paddingX={3}
      paddingY={2}
      borderTopWidth="1px"
      borderColor="border.muted"
      data-testid="eval-review"
    >
      <HStack gap={2} align="flex-start">
        <VStack align="stretch" gap={0.5} minWidth={0}>
          {review.corrections.map(({ id, words, note }) => (
            <Text key={id} textStyle="xs" color="fg.muted">
              <Text as="span" color="fg" fontWeight="medium">
                {words}
              </Text>
              {note && `. ${note}`}
            </Text>
          ))}
        </VStack>
        <Spacer />
        {review.correctable && !isOpen && (
          <Button size="2xs" variant="outline" onClick={() => setIsOpen(true)}>
            Disagree
          </Button>
        )}
      </HStack>
      {review.correctable && isOpen && (
        <Box paddingTop={review.corrections.length > 0 ? 2 : 0}>
          <Lent
            of={EvaluationCorrectionFormToken}
            props={{
              projectId: review.projectId,
              evaluationId: review.correctable.evaluationId,
              canTeach: review.canTeach,
              onClose: () => setIsOpen(false),
              onCorrected: review.onCorrected,
              onSaved: (words) => {
                setIsOpen(false);
                toaster.create({ title: "Correction saved", description: words, type: "success" });
              },
            }}
          />
        </Box>
      )}
    </Box>
  );
}
