/**
 * An online evaluation's Review tab: people agree or disagree with a sample of its results, and
 * the page shows how often the judge agreed with them (ADR-283).
 * Spec: modules/monitor/specs/online-evaluation-review-screens.feature
 */
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Box, Button, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import type { ReviewBatch } from "@langwatch/evaluation-contract";
import { ClipboardCheck } from "lucide-react";
import { useState } from "react";

import { useOnlineEvaluationChecks } from "../../behavior/use-online-evaluation-checks.ts";
import {
  useOnlineEvaluationReview,
  useReviewedResult,
} from "../../behavior/use-online-evaluation-review.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { hasChecks } from "../../model/online-evaluation-checks.ts";
import {
  exampleRowsOf,
  heldExamplesWordsOf,
  type JudgedText,
  judgedTextsOf,
  canAgreeWith,
  nextToReviewOf,
  otherCorrectionWordsOf,
  ownCorrectionWordsOf,
  type ReviewItem,
  reviewWordsOf,
} from "../../model/online-evaluation-review.ts";
import { AutomaticChecksCard } from "../blocks/online-evaluation-checks.tsx";
import {
  AnswerBadge,
  EarlierReviewBatches,
  ReviewAgreementCard,
  ReviewBatchCard,
  ReviewExamplesCard,
} from "../blocks/online-evaluation-review.tsx";
import { EvaluationCorrectionForm } from "./evaluation-correction-form.tsx";

type Review = ReturnType<typeof useOnlineEvaluationReview>;

export function OnlineEvaluationReview({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string;
}) {
  const host = useMonitorHost();
  const review = useOnlineEvaluationReview({ projectId, monitorId });
  const canManage = host.hasPermission("evaluations:update");
  // A failed refetch keeps the reviews it had: the alert sits above them.
  const failure = review.reviews.isError ? (
    <Box data-testid="review-error">
      <HandledErrorAlert
        error={review.reviews.error}
        fallbackTitle="Couldn't load the reviews of this online evaluation"
        onRetry={() => void review.reviews.refetch()}
      />
    </Box>
  ) : null;
  const { data } = review.reviews;
  if (!data) return failure ?? <Skeleton height="240px" data-testid="review-loading" />;

  const [latest, ...earlier] = data.finishedBatches;
  const startButton = canManage && !data.openBatch && (
    <Button size="sm" loading={review.isStarting} onClick={review.startBatch}>
      Start a review batch
    </Button>
  );
  return (
    <VStack align="stretch" gap={4} data-testid="review-tab">
      {failure}
      {!latest && !data.openBatch && (
        <NoDataInfoBlock
          title="No reviews yet"
          description="Your team reviews 20 to 40 results. The page then shows how often the judge agreed with you."
          icon={<ClipboardCheck size={24} />}
          primaryAction={startButton || undefined}
        />
      )}
      {latest && <ReviewAgreementCard batch={latest} />}
      {latest && startButton && <HStack>{startButton}</HStack>}
      {data.openBatch && (
        <OpenBatch
          key={data.openBatch.id}
          projectId={projectId}
          batch={data.openBatch}
          review={review}
          canManage={canManage}
        />
      )}
      <AutomaticChecks projectId={projectId} monitorId={monitorId} canManage={canManage} />
      {data.learns && (
        <ReviewExamplesCard
          examples={exampleRowsOf(data.examples)}
          max={data.maxExamples}
          heldWords={heldExamplesWordsOf(data)}
          canRemove={canManage}
          isRemoving={review.isRemoving}
          onRemove={review.removeExample}
        />
      )}
      <EarlierReviewBatches batches={earlier} />
    </VStack>
  );
}

function AutomaticChecks({
  projectId,
  monitorId,
  canManage,
}: {
  projectId: string;
  monitorId: string;
  canManage: boolean;
}) {
  const { checks, setRejudge, isSwitching } = useOnlineEvaluationChecks({ projectId, monitorId });
  return (
    <>
      {checks.isError && (
        <HandledErrorAlert
          error={checks.error}
          fallbackTitle="Couldn't load the automatic checks"
          onRetry={() => void checks.refetch()}
        />
      )}
      {checks.data && hasChecks(checks.data) && (
        <AutomaticChecksCard
          checks={checks.data}
          canManage={canManage}
          isSwitching={isSwitching}
          onSwitch={setRejudge}
        />
      )}
    </>
  );
}

function OpenBatch({
  projectId,
  batch,
  review,
  canManage,
}: {
  projectId: string;
  batch: ReviewBatch;
  review: Review;
  canManage: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const openedId = picked ?? nextToReviewOf({ items: batch.items, after: null });
  const openedAt = batch.items.findIndex(({ evaluationId }) => evaluationId === openedId);
  const opened = batch.items[openedAt];
  const position = openedAt + 1;
  return (
    <ReviewBatchCard
      batch={batch}
      openedId={openedId}
      canFinish={canManage}
      isFinishing={review.isFinishing}
      onOpen={setPicked}
      onFinish={() => review.finishBatch(batch.id)}
      opened={
        opened &&
        (opened.isGone ? (
          <GoneResult position={position} />
        ) : (
          <OpenedResult
            key={opened.evaluationId}
            projectId={projectId}
            batchId={batch.id}
            item={opened}
            position={position}
            review={review}
            canTeach={canManage}
            onDisagree={() => setPicked(opened.evaluationId)}
            onReviewed={() => {
              // A save that finishes late never moves a person off the row they opened since.
              const next = nextToReviewOf({ items: batch.items, after: opened.evaluationId });
              setPicked((now) => (now === null || now === opened.evaluationId ? next : now));
            }}
          />
        ))
      }
    />
  );
}

function OpenedResult({
  projectId,
  batchId,
  item,
  position,
  review,
  canTeach,
  onDisagree,
  onReviewed,
}: {
  projectId: string;
  batchId: string;
  item: ReviewItem;
  /** Its number in the batch's list. */
  position: number;
  review: Review;
  canTeach: boolean;
  /** Keeps this result open while it is corrected, whatever the batch reads meanwhile. */
  onDisagree: () => void;
  onReviewed: () => void;
}) {
  const host = useMonitorHost();
  const [isCorrecting, setIsCorrecting] = useState(false);
  const { evaluationId, traceId } = item;
  const reviewed = useReviewedResult({ projectId, evaluationId });
  const { result, canReadReview } = reviewed;
  const canReview = canReadReview && host.hasPermission("annotations:create");
  const isCorrectedByOther = Boolean(result?.otherCorrection);
  const canAgree = canReview && canAgreeWith(item) && !isCorrectedByOther;
  // With their own correction beside it, saving that again is their review.
  const canKeep = canReview && !item.review && isCorrectedByOther && !result?.correction;
  const ownCorrection =
    result && canReview && canAgreeWith(item) ? ownCorrectionWordsOf(result) : "";
  const otherCorrection = result ? otherCorrectionWordsOf(result) : "";
  const agree = () => {
    if (result) review.agree({ batchId, shown: result, onDone: onReviewed });
  };
  return (
    <VStack
      align="stretch"
      gap={3}
      paddingX={5}
      paddingY={4}
      borderYWidth="1px"
      borderColor="border.muted"
      bg="bg.subtle"
      data-testid="review-opened"
    >
      <ResultTitle position={position} />
      <HStack gap={2}>
        <Text textStyle="sm" color="fg.muted">
          The judge said
        </Text>
        <AnswerBadge answer={item} />
        {item.review && (
          <Text textStyle="sm" color="fg.muted">
            {reviewWordsOf(item)}
          </Text>
        )}
      </HStack>
      <WhatWasJudged
        reviewed={reviewed}
        readAgain={() => {
          reviewed.readAgain();
          // A result that is gone by now is left out of the batch once that is read again.
          void review.reviews.refetch();
        }}
      />
      {!isCorrecting && otherCorrection && (
        <Text textStyle="sm" data-testid="review-other-correction">
          {otherCorrection}
        </Text>
      )}
      {!isCorrecting && ownCorrection && (
        <Text textStyle="sm" data-testid="review-own-correction">
          {ownCorrection}
        </Text>
      )}
      {isCorrecting ? (
        <EvaluationCorrectionForm
          projectId={projectId}
          evaluationId={evaluationId}
          canTeach={canTeach}
          onClose={() => setIsCorrecting(false)}
          onCorrected={() => void 0}
          onSaved={(words) => {
            host.succeeded({ title: "Correction saved", description: words });
            onReviewed();
          }}
        />
      ) : (
        <HStack gap={2} flexWrap="wrap">
          {canReview && (
            <>
              {canAgree && (
                <Button
                  size="sm"
                  loading={review.isAgreeing}
                  // Agreeing deletes their own correction, so it is read before they can.
                  disabled={!result}
                  onClick={agree}
                >
                  Agree
                </Button>
              )}
              {canKeep && (
                <Button size="sm" loading={review.isAgreeing} onClick={agree}>
                  Keep this correction
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onDisagree();
                  setIsCorrecting(true);
                }}
              >
                Disagree
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => host.openOverlay({ drawer: "traceV2Details", params: { traceId } })}
          >
            Open trace
          </Button>
        </HStack>
      )}
    </VStack>
  );
}

/** A result that was deleted or passed its retention: nothing is left to read or to review. */
function GoneResult({ position }: { position: number }) {
  return (
    <VStack
      align="stretch"
      gap={1}
      paddingX={5}
      paddingY={4}
      borderYWidth="1px"
      borderColor="border.muted"
      bg="bg.subtle"
      data-testid="review-opened"
    >
      <ResultTitle position={position} />
      <Text textStyle="sm" color="fg.muted">
        This result no longer exists. The batch can finish without it.
      </Text>
    </VStack>
  );
}

function ResultTitle({ position }: { position: number }) {
  return (
    <Text textStyle="sm" fontWeight="semibold">
      {`Result ${position}`}
    </Text>
  );
}

/** What the judge read and why it answered so. */
function WhatWasJudged({
  reviewed: { result, inputs, isReading, error },
  readAgain,
}: {
  reviewed: ReturnType<typeof useReviewedResult>;
  readAgain: () => void;
}) {
  if (isReading) return <Skeleton height="96px" data-testid="review-judged-loading" />;
  if (error) {
    return (
      <HandledErrorAlert
        error={error}
        fallbackTitle="Couldn't read what was judged"
        onRetry={readAgain}
      />
    );
  }
  const texts = judgedTextsOf(inputs);
  return (
    <VStack align="stretch" gap={3}>
      {texts.map((judged) => (
        <LabelledText key={judged.name} {...judged} />
      ))}
      {texts.length === 0 && (
        <Text textStyle="sm" color="fg.muted">
          The text it judged is not here. Open the trace to read it.
        </Text>
      )}
      {result?.reasoning && <LabelledText name="Reasoning" text={result.reasoning} />}
    </VStack>
  );
}

function LabelledText({ name, text }: JudgedText) {
  return (
    <Box>
      <Text textStyle="xs" color="fg.muted">
        {name}
      </Text>
      <Text
        textStyle="sm"
        whiteSpace="pre-wrap"
        wordBreak="break-word"
        maxHeight="200px"
        overflowY="auto"
      >
        {text}
      </Text>
    </Box>
  );
}
