/** The traces a statement matched lately, or in plain words why there are none to list. */
import type { TriggerMatchPreviewGap } from "@langwatch/automation-contract";
import { Card } from "@langwatch/design-system/card";
import { Button, HStack, Link, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { ExternalLink, Lock } from "lucide-react";

import type { TriggerMatchPreviewState } from "../../behavior/use-trigger-match-preview.ts";
import { formatTimeAgo } from "../../model/relative-time.ts";
import {
  clippedText,
  LISTED_TEXT_MAX,
  type MatchedTrace,
} from "../../model/trigger-match-preview.ts";

const GAP_WORDS: Readonly<Record<TriggerMatchPreviewGap, string>> = {
  value: "A value alert watches one number, so there are no single traces to list.",
  trace_id: "Add TraceId to the columns the query selects to see matching traces here.",
  invalid: "This query cannot be used in an automation yet, so there is nothing to preview.",
};

function Note({ children }: { children: string }) {
  return (
    <Text textStyle="sm" color="fg.muted">
      {children}
    </Text>
  );
}

/** One side of a trace: its text, or that it is hidden and who can see it. */
function TraceText({
  label,
  text,
  isHidden,
  visibleTo,
}: {
  label: string;
  text: string | null | undefined;
  isHidden: boolean;
  visibleTo: string | null | undefined;
}) {
  if (isHidden) {
    return (
      <HStack gap={1} color="fg.muted">
        <Lock size={12} aria-hidden />
        <Text textStyle="xs">
          {label}: hidden from you{visibleTo ? `, visible to ${visibleTo}` : ""}
        </Text>
      </HStack>
    );
  }
  return (
    <Text textStyle="xs" color="fg.muted" lineClamp={2} overflowWrap="anywhere">
      {label}: {text ? clippedText({ text, max: LISTED_TEXT_MAX }) : "none captured"}
    </Text>
  );
}

function MatchedTraceRow({ trace, href }: { trace: MatchedTrace; href: string }) {
  return (
    <VStack
      align="stretch"
      gap={1}
      paddingX={3}
      paddingY={2}
      borderBottomWidth="1px"
      borderColor="border"
      _last={{ borderBottomWidth: 0 }}
      data-testid="matched-trace"
    >
      <HStack gap={2}>
        <Text textStyle="sm" flex="1" minWidth="0" lineClamp={1}>
          {trace.traceName || "Trace"}
        </Text>
        <Text textStyle="xs" color="fg.muted" flexShrink={0}>
          {formatTimeAgo(trace.timestamp)}
        </Text>
        <Link
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          textStyle="xs"
          flexShrink={0}
          aria-label={`Open trace ${trace.traceName || trace.traceId}`}
        >
          Open trace <ExternalLink size={12} aria-hidden />
        </Link>
      </HStack>
      <TraceText
        label="Input"
        text={trace.input}
        isHidden={trace.inputRedacted === true}
        visibleTo={trace.inputVisibleTo}
      />
      <TraceText
        label="Output"
        text={trace.output}
        isHidden={trace.outputRedacted === true}
        visibleTo={trace.outputVisibleTo}
      />
    </VStack>
  );
}

function countWords({ shown, hasMore }: { shown: number; hasMore: boolean }): string {
  if (hasMore) return `${shown} of the traces that matched in the last 7 days.`;
  return shown === 1
    ? "1 trace matched in the last 7 days."
    : `${shown} traces matched in the last 7 days.`;
}

function notShownWords(count: number): string {
  return count === 1
    ? "1 more matched, but the traces list does not show it to you."
    : `${count} more matched, but the traces list does not show them to you.`;
}

function TraceList({
  state,
  traceHref,
}: {
  state: Extract<TriggerMatchPreviewState, { kind: "ready" }>;
  traceHref: (traceId: string) => string;
}) {
  const { traces, hasMore, notShown } = state;
  return (
    <VStack align="stretch" gap={2}>
      {traces.length > 0 && (
        <>
          <Note>{countWords({ shown: traces.length, hasMore })}</Note>
          <Card variant="frame" padding="none" bodyLayout="stack">
            {traces.map((trace) => (
              <MatchedTraceRow key={trace.traceId} trace={trace} href={traceHref(trace.traceId)} />
            ))}
          </Card>
        </>
      )}
      {notShown > 0 && <Note>{notShownWords(notShown)}</Note>}
    </VStack>
  );
}

export function MatchedTraces({
  state,
  traceHref,
}: {
  state: TriggerMatchPreviewState;
  traceHref: (traceId: string) => string;
}) {
  switch (state.kind) {
    case "idle":
      return null;
    case "loading":
      return <SkeletonRows rows={3} label="Looking for matching traces" />;
    case "no_permission":
      return <Note>You need permission to see traces to preview what this matches.</Note>;
    case "unavailable":
      return <Note>{GAP_WORDS[state.reason]}</Note>;
    case "failed":
      return (
        <VStack align="start" gap={2} role="alert">
          <Text textStyle="sm" color="fg.error">
            {state.words}
          </Text>
          <Button size="xs" variant="outline" onClick={state.retry}>
            Try again
          </Button>
        </VStack>
      );
    case "empty":
      return (
        <Note>Nothing matched in the last 7 days. The automation acts on the next match.</Note>
      );
    case "ready":
      return <TraceList state={state} traceHref={traceHref} />;
  }
}
