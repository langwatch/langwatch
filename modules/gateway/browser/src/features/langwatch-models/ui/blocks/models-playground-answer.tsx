import { Link } from "@langwatch/browser-host/link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { Chip } from "@langwatch/design-system/chip";
import { HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import type { PlaygroundRunResult } from "@langwatch/gateway-contract";

import {
  type PlaygroundRefusal,
  playgroundCostText,
  playgroundLatencyText,
  playgroundScoreText,
} from "../../model/playground-run.ts";

/** What the answer pane holds: nothing yet, a run on its way, an answer or a refusal. */
export type PlaygroundOutcome =
  | Readonly<{ state: "empty" }>
  | Readonly<{ state: "running" }>
  | Readonly<{ state: "answered"; result: PlaygroundRunResult }>
  | Readonly<{
      state: "refused";
      refusal: PlaygroundRefusal;
      /** The registry's copy, for a refusal the page has no own words for. */
      copy: {
        title: string;
        description: string;
        tips?: readonly string[];
        docsUrl?: string;
        traceId?: string;
      };
      /** What an unfinished run was charged; absent when nothing was. */
      costUsd?: number;
    }>;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Text fontSize="sm" data-testid={`playground-${label}`}>
      {label} {value}
    </Text>
  );
}

function AnswerBody({ result }: { result: PlaygroundRunResult }) {
  switch (result.mode) {
    case "judge":
      return (
        <VStack align="stretch" gap={2}>
          <HStack gap={2}>
            <Chip
              tone={result.passed ? "green" : "red"}
              value={result.passed ? "Passed" : "Failed"}
            />
            <Text fontSize="sm">Score {playgroundScoreText({ score: result.score })} of 1</Text>
          </HStack>
          <Text fontSize="sm" whiteSpace="pre-wrap">
            {result.reasoning}
          </Text>
        </VStack>
      );
    case "decision":
      return (
        <HStack>
          <Chip tone={result.answer ? "green" : "neutral"} value={result.answer ? "Yes" : "No"} />
        </HStack>
      );
    case "pii":
      return (
        <VStack align="stretch" gap={3}>
          <Text fontSize="sm" whiteSpace="pre-wrap" data-testid="playground-masked">
            {result.text}
          </Text>
          {result.entities.length === 0 && (
            <Text fontSize="sm" color="fg.muted">
              No personal data found.
            </Text>
          )}
        </VStack>
      );
  }
}

/** The answer, its latency and its exact cost; or why the run was refused and what to do. */
export function ModelsPlaygroundAnswer({
  outcome,
  addCreditsHref,
  dataPrivacyHref,
}: {
  outcome: PlaygroundOutcome;
  addCreditsHref: string;
  dataPrivacyHref: string;
}) {
  const result = outcome.state === "answered" ? outcome.result : void 0;
  const chargedUsd = outcome.state === "refused" ? outcome.costUsd : void 0;
  return (
    <Card variant="panel" data-testid="playground-answer">
      <VStack align="stretch" gap={4}>
        <HStack gap={4}>
          <Text fontWeight="semibold">Answer</Text>
          <Spacer />
          {result && (
            <>
              <Stat label="Latency" value={playgroundLatencyText({ ms: result.latencyMs })} />
              <Stat label="Cost" value={playgroundCostText({ usd: result.costUsd })} />
            </>
          )}
          {chargedUsd !== void 0 && (
            <Stat label="Cost" value={playgroundCostText({ usd: chargedUsd })} />
          )}
        </HStack>
        {outcome.state === "empty" && (
          <Text fontSize="sm" color="fg.muted">
            Run to see the answer, the latency and the exact cost.
          </Text>
        )}
        {outcome.state === "running" && (
          <Text fontSize="sm" color="fg.muted">
            Running…
          </Text>
        )}
        {outcome.state === "answered" && <AnswerBody result={outcome.result} />}
        {outcome.state === "refused" && (
          <RefusalBanner
            outcome={outcome}
            addCreditsHref={addCreditsHref}
            dataPrivacyHref={dataPrivacyHref}
          />
        )}
      </VStack>
    </Card>
  );
}

function RefusalBanner({
  outcome,
  addCreditsHref,
  dataPrivacyHref,
}: {
  outcome: Extract<PlaygroundOutcome, { state: "refused" }>;
  addCreditsHref: string;
  dataPrivacyHref: string;
}) {
  const { refusal, copy } = outcome;
  switch (refusal.kind) {
    case "add_credits":
      return (
        <Banner
          placement="inline"
          status="warning"
          title="Nothing was charged"
          action={
            <BannerAction asChild>
              <Link href={addCreditsHref}>Add credits</Link>
            </BannerAction>
          }
        >
          {refusal.message}
        </Banner>
      );
    case "accept_pii_price":
      return (
        <Banner
          placement="inline"
          status="info"
          title="Nothing was charged"
          action={
            <BannerAction asChild>
              <Link href={dataPrivacyHref}>Open Data privacy</Link>
            </BannerAction>
          }
        >
          {refusal.message}
        </Banner>
      );
    case "not_enabled":
      return (
        <Banner placement="inline" status="info" title="Nothing was charged">
          {refusal.message}
        </Banner>
      );
    case "other":
      return (
        <Banner placement="inline" status="error" title={copy.title}>
          <VStack align="stretch" gap={1}>
            <Text>{copy.description}</Text>
            {copy.tips?.map((tip) => (
              <Text key={tip}>{tip}</Text>
            ))}
            {(copy.docsUrl ?? copy.traceId) && (
              <HStack gap={2} textStyle="xs" color="fg.subtle">
                {copy.docsUrl && (
                  <Link href={copy.docsUrl} target="_blank" rel="noopener noreferrer">
                    Docs
                  </Link>
                )}
                {copy.traceId && <Text>Error ID: {copy.traceId}</Text>}
              </HStack>
            )}
          </VStack>
        </Banner>
      );
  }
}
