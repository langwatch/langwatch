import {
  formatCost,
  formatDuration,
  formatTokens,
} from "@langwatch/design-system/display-formatters";
import {
  Box,
  Button,
  HStack,
  Icon,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { SpanDetail } from "@langwatch/trace-contract";
import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { useTraceQueryArgs } from "../../../../../behavior/explorer/use-trace-query-args.ts";
import { useSpansFullRead } from "../../../../../behavior/reads/use-trace-detail-reads.ts";
import { SpanReadCutNote } from "../../../../elements/explorer/trace-drawer/span-read-cut-note.tsx";

const LLM_REQUEST_SPAN = "claude_code.llm_request";
const TOOL_SPAN = "claude_code.tool";
/**
 * Routed Databricks Genie turns (ADR-088 v7): the generated-SQL span renders
 * as a tool step — label is the query description, arg is the SQL itself.
 */
const GENIE_QUERY_SPAN = "databricks_genie.query";
const GENIE_MESSAGE_SPAN = "databricks_genie.message";
const TOOL_SPAN_NAMES = new Set([TOOL_SPAN, GENIE_QUERY_SPAN]);

/**
 * Whether a conversation turn is a routed Genie message with steps worth opening.
 */
export function turnHasGenieSteps(turn: { traceName?: string | null; spanCount: number }): boolean {
  return turn.traceName === GENIE_MESSAGE_SPAN && turn.spanCount > 1;
}

const CELL = { textStyle: "monoSm" } as const;

interface TurnStepsProps {
  traceId: string;
  /** Partition-pruning hint for the span read. */
  occurredAtMs?: number;
  /** Off the turn's summary, so the count costs no query. */
  spanCount: number;
}

/**
 * What actually ran inside one coding-agent turn.
 */
export const TurnSteps = memo(function TurnSteps({
  traceId,
  occurredAtMs,
  spanCount,
}: TurnStepsProps) {
  const [isOpen, setIsOpen] = useState(false);
  // A conversation's turns belong to the member the drawer is on.
  const { projectId, tenantId } = useTraceQueryArgs();

  const query = useSpansFullRead({
    projectId,
    traceId,
    occurredAtMs,
    tenantId,
    enabled: isOpen && projectId !== "",
  });

  const steps = useMemo(() => selectSteps(query.data?.spans ?? []), [query.data]);

  if (spanCount === 0) return null;

  return (
    <VStack align="stretch" gap={1} paddingLeft={7}>
      <Button
        size="xs"
        variant="ghost"
        alignSelf="flex-start"
        color="fg.muted"
        gap={1}
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
      >
        <Icon as={isOpen ? ChevronDown : ChevronRight} boxSize="12px" />
        {isOpen ? "Hide steps" : `${spanCount} steps ran`}
      </Button>

      {isOpen && (
        <Box borderLeftWidth="1px" borderColor="border.muted" paddingLeft={3} paddingY={1}>
          <SpanReadCutNote truncation={query.data?.truncation} kind="derived" />
          {query.isLoading && (
            <VStack align="stretch" gap={1.5} aria-busy="true">
              {["55%", "70%", "40%"].map((w) => (
                <Skeleton key={w} height="10px" width={w} borderRadius="sm" />
              ))}
            </VStack>
          )}
          {!query.isLoading && query.isError && (
            <Text textStyle="2xs" color="fg.error">
              Couldn&apos;t load this turn&apos;s steps
            </Text>
          )}
          {!query.isLoading && !query.isError && steps.length === 0 && (
            <Text textStyle="2xs" color="fg.subtle">
              No model or tool steps recorded
            </Text>
          )}
          {!query.isLoading && !query.isError && steps.length > 0 && (
            <VStack align="stretch" gap={0.5}>
              {steps.map((step) => (
                <StepRow key={step.spanId} step={step} />
              ))}
            </VStack>
          )}
        </Box>
      )}
    </VStack>
  );
});

interface Step {
  spanId: string;
  kind: "model" | "tool";
  label: string;
  arg: string | null;
  durationMs: number;
  isError: boolean;
  tokens: number;
  costUsd: number;
}

/** The turn's model calls and tool runs, in the order they happened. */
function selectSteps(spans: SpanDetail[]): Step[] {
  return spans
    .filter((span) => span.name === LLM_REQUEST_SPAN || TOOL_SPAN_NAMES.has(span.name))
    .slice()
    .toSorted((a, b) => a.startTimeMs - b.startTimeMs)
    .map((span) => {
      const params = (span.params ?? {}) as Record<string, unknown>;
      const isTool = TOOL_SPAN_NAMES.has(span.name);
      return {
        spanId: span.spanId,
        kind: isTool ? ("tool" as const) : ("model" as const),
        label: isTool ? (asString(params.tool_name) ?? "Tool") : (span.model ?? "model"),
        arg: isTool ? (asString(params.full_command) ?? asString(params.file_path)) : null,
        durationMs: span.durationMs,
        isError: span.status === "error",
        tokens: (span.metrics?.promptTokens ?? 0) + (span.metrics?.completionTokens ?? 0),
        costUsd: span.metrics?.cost ?? 0,
      };
    });
}

function StepRow({ step }: { step: Step }) {
  const isTool = step.kind === "tool";
  const kindColor = isTool ? "green.fg" : "blue.fg";
  return (
    <HStack gap={2} align="baseline">
      <Text
        {...CELL}
        color={step.isError ? "red.fg" : kindColor}
        flexShrink={0}
        userSelect="none"
        aria-hidden
      >
        {isTool ? "⏺" : "◆"}
      </Text>
      <Text {...CELL} color="fg" flexShrink={0}>
        {step.label}
      </Text>
      {step.arg && (
        <Text {...CELL} color="fg.subtle" truncate minWidth={0} flex={1}>
          {step.arg}
        </Text>
      )}
      <Box flex={step.arg ? undefined : 1} />
      {step.tokens > 0 && (
        <Text {...CELL} color="fg.subtle" flexShrink={0}>
          {`${formatTokens(step.tokens)} tokens`}
        </Text>
      )}
      {step.costUsd > 0 && (
        <Text {...CELL} color="fg.subtle" flexShrink={0}>
          {formatCost(step.costUsd)}
        </Text>
      )}
      {step.durationMs > 0 && (
        <Text {...CELL} color="fg.subtle" flexShrink={0}>
          {formatDuration(step.durationMs)}
        </Text>
      )}
    </HStack>
  );
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
