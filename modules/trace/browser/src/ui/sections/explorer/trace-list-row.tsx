/**
 * One trace as the trace table lists it, for screens that list traces of their own: its status,
 * age, name, duration and cost, then its input and output as the table's preview draws them. The
 * name opens the trace. A screen may show the part it matched instead of the input and output.
 */
import { useDrawer } from "@langwatch/browser-host/drawer";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { formatCost, formatDuration } from "@langwatch/design-system/display-formatters";
import {
  Button,
  Circle,
  HStack,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { TraceListRowProps } from "@langwatch/trace-client";
import {
  parseMediaRefs,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  type TraceHeader,
} from "@langwatch/trace-contract";
import type { ReactNode } from "react";

import { formatPreview } from "../../../behavior/preview-formatter.ts";
import { formatRelativeTime, STATUS_COLORS } from "../../../model/display-formatters.ts";
import { TRACE_DRAWER_NAME, traceDrawerParams } from "../../../model/trace-drawer-params.ts";
import { useTraceHeader } from "../use-trace-header.ts";
import { IOPreview } from "./trace-table/io-preview.tsx";

/** The row's frame: its lines on the left, what the screen puts at the end on the right. */
function RowFrame({
  traceId,
  trailing,
  children,
}: {
  traceId: string;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <HStack
      align="flex-start"
      gap={3}
      width="full"
      minWidth={0}
      data-testid={`trace-row-${traceId}`}
    >
      <VStack align="stretch" gap={1} flex={1} minWidth={0}>
        {children}
      </VStack>
      {trailing}
    </HStack>
  );
}

/** The trace's name, which opens it. */
function TraceName({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <Button
      variant="plain"
      size="xs"
      height="auto"
      minWidth={0}
      padding={0}
      color="fg"
      flexShrink={1}
      justifyContent="flex-start"
      _hover={{ textDecoration: "underline" }}
      onClick={onOpen}
      data-testid="trace-row-open"
    >
      <Text as="span" textStyle="sm" fontWeight="medium" truncate>
        {name}
      </Text>
    </Button>
  );
}

/** A quiet word on the row's first line, such as its age or its cost. */
function RowFact({ children, testId }: { children: string; testId: string }) {
  return (
    <Text
      as="span"
      textStyle="xs"
      color="fg.muted"
      whiteSpace="nowrap"
      flexShrink={0}
      data-testid={testId}
    >
      {children}
    </Text>
  );
}

function MatchLine({ label, text }: { label: string; text: string }) {
  return (
    <HStack align="flex-start" gap={2} data-testid="trace-row-match">
      <Text
        textStyle="sm"
        fontFamily="mono"
        fontWeight="semibold"
        color="purple.fg"
        flexShrink={0}
        minWidth="68px"
        maxWidth="140px"
        truncate
        title={label}
      >
        {label}
      </Text>
      <Text textStyle="sm" color="fg.muted" lineClamp={2} minWidth={0}>
        {formatPreview(text, { maxChars: 240, newlines: "space" }).text}
      </Text>
    </HStack>
  );
}

/** The input and output, their images read from the refs the trace kept beside its text. */
function RowIO({ header, input }: { header: TraceHeader; input?: string | undefined }) {
  return (
    <IOPreview
      input={input ?? header.input ?? null}
      output={header.output ?? null}
      inputMediaRefs={parseMediaRefs(header.attributes[RESERVED_INPUT_MEDIA_REFS])}
      outputMediaRefs={parseMediaRefs(header.attributes[RESERVED_OUTPUT_MEDIA_REFS])}
      inputRedacted={header.inputRedacted ?? null}
      outputRedacted={header.outputRedacted ?? null}
      showMissingPlaceholders
      density="comfortable"
    />
  );
}

export function TraceListRow({
  traceId,
  occurredAtMs,
  note,
  input,
  match,
  opens = "trace",
  trailing,
}: TraceListRowProps) {
  const { project } = useOrganizationTeamProject();
  const { openDrawer } = useDrawer();
  const { header, isError, retry } = useTraceHeader({
    projectId: project?.id ?? "",
    traceId,
    occurredAtMs,
    full: false,
  });
  const open = () =>
    openDrawer(TRACE_DRAWER_NAME, {
      ...traceDrawerParams({ traceId, occurredAtMs: header?.timestamp ?? occurredAtMs ?? null }),
      ...(opens === "conversation" ? { mode: "conversation" } : {}),
    });

  if (!header && isError) {
    return (
      <RowFrame traceId={traceId} trailing={trailing}>
        <TraceName name={`Trace ${traceId}`} onOpen={open} />
        <HStack gap={1.5} minWidth={0}>
          <Text textStyle="xs" color="fg.muted" truncate>
            Couldn't read this trace.
          </Text>
          <Button size="2xs" variant="ghost" flexShrink={0} onClick={retry}>
            Retry
          </Button>
        </HStack>
      </RowFrame>
    );
  }

  // A verdict or a button waits for the text it is about.
  if (!header) {
    return (
      <RowFrame traceId={traceId}>
        <Skeleton height="14px" width="45%" borderRadius="sm" />
        <Skeleton height="12px" width="80%" borderRadius="sm" />
        <Skeleton height="12px" width="70%" borderRadius="sm" />
      </RowFrame>
    );
  }

  const cost = header.totalCost ?? 0;
  const facts = [
    formatDuration(header.durationMs),
    note,
    cost > 0 ? formatCost(cost) : undefined,
  ].filter(Boolean);
  return (
    <RowFrame traceId={traceId} trailing={trailing}>
      <HStack gap={1.5} minWidth={0}>
        <Circle size="6px" bg={STATUS_COLORS[header.status]} flexShrink={0} />
        <RowFact testId="trace-row-age">{formatRelativeTime(header.timestamp)}</RowFact>
        <TraceName name={header.traceName || header.name || `Trace ${traceId}`} onOpen={open} />
        <RowFact testId="trace-row-facts">{facts.join(" · ")}</RowFact>
      </HStack>
      {match ? <MatchLine {...match} /> : <RowIO header={header} input={input} />}
    </RowFrame>
  );
}
