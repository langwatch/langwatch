/**
 * The cards of an online evaluation's Review tab: the agreement number, the open batch's results,
 * the judge's examples and the earlier batches (ADR-283).
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { Badge, Button, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import type {
  ReviewBatch,
  ReviewBatchSummary,
  ReviewedAnswer,
} from "@langwatch/evaluation-contract";
import type { ReactNode } from "react";

import {
  agreementWordsOf,
  answerBadgeOf,
  batchFactsOf,
  disagreementWordsOf,
  goneWordsOf,
  progressWordsOf,
  type ReviewExampleRow,
  type ReviewItem,
  reviewWordsOf,
  smallBatchWordsOf,
} from "../../model/online-evaluation-review.ts";

export function AnswerBadge({ answer }: { answer: ReviewedAnswer }) {
  const { text, palette } = answerBadgeOf(answer);
  return (
    <Badge colorPalette={palette} variant="subtle" size="sm" maxWidth="full" truncate title={text}>
      {text}
    </Badge>
  );
}

/** The newest finished batch's number, and what it was counted on. */
export function ReviewAgreementCard({ batch }: { batch: ReviewBatchSummary }) {
  return (
    <Card padding="lg" data-testid="review-agreement">
      <VStack align="stretch" gap={1}>
        <Text textStyle="lg" fontWeight="semibold">
          {agreementWordsOf(batch)}
        </Text>
        <Text textStyle="sm" color="fg.muted">
          {[disagreementWordsOf(batch), batchFactsOf(batch)].filter(Boolean).join(". ")}
        </Text>
      </VStack>
    </Card>
  );
}

export function ReviewBatchCard({
  batch,
  openedId,
  opened,
  canFinish,
  isFinishing,
  onOpen,
  onFinish,
}: {
  batch: ReviewBatch;
  openedId: string | null;
  /** The opened result, drawn by the page: it reads what was judged. */
  opened: ReactNode;
  canFinish: boolean;
  isFinishing: boolean;
  onOpen: (evaluationId: string) => void;
  onFinish: () => void;
}) {
  return (
    <Card padding="none" data-testid="review-batch">
      <HStack paddingX={5} paddingY={4} gap={3} flexWrap="wrap">
        <VStack align="stretch" gap={0}>
          <Text textStyle="sm" fontWeight="semibold">
            Review batch
          </Text>
          <Text textStyle="sm" color="fg.muted" data-testid="review-progress">
            {[progressWordsOf(batch), goneWordsOf(batch), smallBatchWordsOf(batch)]
              .filter(Boolean)
              .join(" ")}
          </Text>
        </VStack>
        <Spacer />
        {canFinish && (
          <Button
            size="sm"
            variant="outline"
            loading={isFinishing}
            disabled={batch.reviewed < batch.required}
            onClick={onFinish}
          >
            Finish batch
          </Button>
        )}
      </HStack>
      {opened}
      <ListTable headerCase="sentence" tableLayout="fixed">
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="80px">Result</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="40%">Judge said</ListTable.ColumnHeader>
            <ListTable.ColumnHeader>Your team said</ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {batch.items.map((item, index) => (
            <ReviewItemRow
              key={item.evaluationId}
              item={item}
              position={index + 1}
              isOpened={item.evaluationId === openedId}
              onOpen={() => onOpen(item.evaluationId)}
            />
          ))}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

function ReviewItemRow({
  item,
  position,
  isOpened,
  onOpen,
}: {
  item: ReviewItem;
  position: number;
  isOpened: boolean;
  onOpen: () => void;
}) {
  return (
    <ListTable.Row onActivate={onOpen} data-testid="review-item" aria-current={isOpened}>
      <ListTable.Cell>
        <Text textStyle="sm" fontWeight={isOpened ? "semibold" : "normal"}>
          <ListTable.RowAction onActivate={onOpen} aria-label={`Open result ${position}`}>
            {position}
          </ListTable.RowAction>
        </Text>
      </ListTable.Cell>
      <ListTable.Cell>
        <AnswerBadge answer={item} />
      </ListTable.Cell>
      <ListTable.Cell>
        <Text textStyle="sm" color={item.review ? "fg" : "fg.muted"}>
          {reviewWordsOf(item)}
        </Text>
      </ListTable.Cell>
    </ListTable.Row>
  );
}

/** The corrected results the judge reads before each trace it judges. */
export function ReviewExamplesCard({
  examples,
  max,
  heldWords,
  canRemove,
  isRemoving,
  onRemove,
}: {
  examples: readonly ReviewExampleRow[];
  max: number;
  /** Why the examples are not in use yet; empty when they are. */
  heldWords: string;
  canRemove: boolean;
  isRemoving: boolean;
  onRemove: (annotationId: string) => void;
}) {
  return (
    <Card
      title="Examples the judge learns from"
      description={`${examples.length} of ${max}`}
      padding="lg"
      data-testid="review-examples"
    >
      {heldWords && (
        <Text textStyle="sm" color="fg.muted" paddingBottom={3} data-testid="review-examples-held">
          {heldWords}
        </Text>
      )}
      {examples.length === 0 ? (
        <Text textStyle="sm" color="fg.muted">
          None yet. Disagree with a result to add it here.
        </Text>
      ) : (
        <VStack align="stretch" gap={3}>
          {examples.map((example) => (
            <HStack key={example.annotationId} gap={3} data-testid="review-example">
              <VStack align="stretch" gap={0} flex={1} minWidth={0}>
                <Text textStyle="sm" truncate title={example.text}>
                  {example.text || "You cannot read what was judged."}
                </Text>
                <Text textStyle="xs" color="fg.muted">
                  {[`Should be ${example.expected}`, example.note].filter(Boolean).join(". ")}
                </Text>
              </VStack>
              {canRemove && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={isRemoving}
                  aria-label={`Remove example ${example.text || example.annotationId}`}
                  onClick={() => onRemove(example.annotationId)}
                >
                  Remove
                </Button>
              )}
            </HStack>
          ))}
        </VStack>
      )}
    </Card>
  );
}

/** The finished batches before the one whose number is shown. */
export function EarlierReviewBatches({ batches }: { batches: readonly ReviewBatchSummary[] }) {
  if (batches.length === 0) return null;
  return (
    <Card title="Earlier batches" padding="lg" data-testid="review-earlier">
      <VStack align="stretch" gap={2}>
        {batches.map((batch) => (
          <HStack key={batch.id} gap={3}>
            <Text textStyle="sm">{`${batch.agreed} of ${batch.reviewed} agreed`}</Text>
            <Text textStyle="sm" color="fg.muted">
              {batchFactsOf(batch)}
            </Text>
          </HStack>
        ))}
      </VStack>
    </Card>
  );
}
