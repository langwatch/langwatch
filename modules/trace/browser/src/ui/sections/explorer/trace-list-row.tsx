/**
 * One trace as a compact two-line row: what the user asked on top, with its status, age and cost,
 * and the reply under it. A screen may name the row and put its own snippet in place of the reply.
 * Lent to screens that list traces of their own.
 */
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { formatCost } from "@langwatch/design-system/display-formatters";
import { Circle, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import type { TraceListRowProps } from "@langwatch/trace-client";

import { formatPreview } from "../../../behavior/preview-formatter.ts";
import { formatRelativeTime, STATUS_COLORS } from "../../../model/display-formatters.ts";
import { useTraceHeader } from "../use-trace-header.ts";

function lineOf(raw: string | null | undefined): string {
  const text = formatPreview(raw, { maxChars: 160, newlines: "space" }).text;
  return text.replace(/\*\*|__|`/g, "");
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

  if (isLoading || !header) {
    return (
      <HStack align="center" gap={3} width="full" minWidth={0} data-testid={`trace-row-${traceId}`}>
        <VStack align="stretch" gap={1.5} flex={1} minWidth={0} paddingY={0.5}>
          <Skeleton height="13px" width="45%" borderRadius="sm" />
          <Skeleton height="11px" width="70%" borderRadius="sm" />
        </VStack>
        {trailing}
      </HStack>
    );
  }

  const asked = lineOf(header.input);
  const reply = lineOf(header.output);
  const heading = title ?? (asked || header.traceName || header.name);
  const under = snippet ?? (reply ? `Reply: ${reply}` : "");
  return (
    <HStack align="center" gap={3} width="full" minWidth={0} data-testid={`trace-row-${traceId}`}>
      <VStack align="stretch" gap={0} flex={1} minWidth={0}>
        <HStack gap={1.5} minWidth={0}>
          <Circle size="6px" bg={STATUS_COLORS[header.status]} flexShrink={0} />
          <Text textStyle="sm" fontWeight="medium" truncate minWidth={0} flex={1}>
            {heading}
          </Text>
          <Text as="span" textStyle="xs" color="fg.subtle" whiteSpace="nowrap" flexShrink={0}>
            {formatRelativeTime(header.timestamp)}
            {(header.totalCost ?? 0) > 0 ? ` · ${formatCost(header.totalCost ?? 0)}` : ""}
          </Text>
        </HStack>
        {under && (
          <Text textStyle="xs" color="fg.muted" truncate paddingLeft="12px">
            {under}
          </Text>
        )}
      </VStack>
      {trailing}
    </HStack>
  );
}
