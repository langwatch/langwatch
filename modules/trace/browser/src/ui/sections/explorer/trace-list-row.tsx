/**
 * One trace drawn the way the Trace Explorer lists it: status, name, when, duration and cost on
 * top, its input and output under them. Lent to screens that list traces of their own.
 */
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { formatCost, formatDuration } from "@langwatch/design-system/display-formatters";
import { Box, Circle, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import type { TraceListRowProps } from "@langwatch/trace-client";

import { formatRelativeTime, STATUS_COLORS } from "../../../model/display-formatters.ts";
import { useTraceHeader } from "../use-trace-header.ts";
import { IOPreview } from "./trace-table/io-preview.tsx";

function Meta({ children }: { children: string }) {
  return (
    <Text as="span" textStyle="xs" color="fg.muted" whiteSpace="nowrap">
      {children}
    </Text>
  );
}

export function TraceListRow({
  traceId,
  occurredAtMs,
  title,
  snippet,
  trailing,
}: TraceListRowProps) {
  const { project } = useOrganizationTeamProject();
  const { header, isLoading } = useTraceHeader({
    projectId: project?.id ?? "",
    traceId,
    occurredAtMs,
    full: false,
  });

  return (
    <HStack align="start" gap={3} width="full" minWidth={0} data-testid={`trace-row-${traceId}`}>
      <VStack align="stretch" gap={1} flex={1} minWidth={0}>
        {isLoading || !header ? (
          <VStack align="stretch" gap={1.5} paddingY={0.5}>
            <Skeleton height="14px" width="45%" borderRadius="sm" />
            <Skeleton height="12px" width="80%" borderRadius="sm" />
          </VStack>
        ) : (
          <>
            <HStack gap={2} minWidth={0}>
              <Circle size="7px" bg={STATUS_COLORS[header.status]} flexShrink={0} />
              <Text textStyle="sm" fontWeight="medium" truncate minWidth={0}>
                {title ?? (header.traceName || header.name)}
              </Text>
              <Meta>{formatRelativeTime(header.timestamp)}</Meta>
              <Meta>{formatDuration(header.durationMs)}</Meta>
              {(header.totalCost ?? 0) > 0 && <Meta>{formatCost(header.totalCost ?? 0)}</Meta>}
            </HStack>
            {snippet ? (
              <Text textStyle="xs" color="fg.muted" lineClamp={2} whiteSpace="pre-wrap">
                {snippet}
              </Text>
            ) : (
              <Box minWidth={0}>
                <IOPreview
                  input={header.input ?? null}
                  output={header.output ?? null}
                  inputRedacted={header.inputRedacted}
                  outputRedacted={header.outputRedacted}
                  showMissingPlaceholders
                />
              </Box>
            )}
          </>
        )}
      </VStack>
      {trailing}
    </HStack>
  );
}
