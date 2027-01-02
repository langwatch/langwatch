/**
 * The Trace Explorer in a window over another page, to pick traces from: its search, filters,
 * time range and table, without its views, export and automations. It reads through the same
 * queries as the Explorer, so what a reader may not see there is hidden here too.
 * @see modules/trace/specs/trace-picker.feature
 */
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { Dialog } from "@langwatch/design-system/dialog";
import { Box, Button, Flex, HStack, Text } from "@langwatch/design-system/primitives";
import type { PickedTrace, TracePickerProps } from "@langwatch/trace-client";
import { PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useBorrowedExplorer } from "../../../behavior/borrow-explorer.ts";
import { useExplorerStore } from "../../../behavior/explorer.store.ts";
import { RowPickProvider } from "../../../behavior/explorer/trace-table/row-pick-context.ts";
import { useUIStore } from "../../../behavior/ui.store.ts";
import { useTraceListQuery } from "../../../features/explorer/behavior/use-trace-list-query.ts";
import { useInstantEvalRunWatch } from "../../../features/instant-eval/behavior/use-instant-eval-run-watch.ts";
import { DensityProvider } from "./density-provider.tsx";
import { useRollingTimeRange } from "./hooks/use-rolling-time-range.ts";
import { InstantEvalProgressBanner } from "./instant-eval-progress-banner.tsx";
import { SearchBar } from "./search-bar/search-bar.tsx";
import { TimeRangePicker } from "./toolbar/time-range-picker.tsx";
import { TraceTable } from "./trace-table/trace-table.tsx";
import { ExplorerLangyActions } from "./traces-page/explorer-langy-actions.tsx";
import { FilterAside } from "./traces-page/filter-aside.tsx";
import { useDebouncedFilterCommit } from "./traces-page/use-debounced-filter-commit.ts";

/** Why the picked traces cannot be used yet, or nothing when they can. */
function blockedBecause({
  count,
  max,
  areSamples,
}: {
  count: number;
  max: number;
  /** Whether the list shows the sample traces of a project that has none of its own yet. */
  areSamples: boolean;
}): string | undefined {
  if (areSamples) return "These are sample traces. Send a trace of your own first";
  if (count === 0) return "Select at least one trace first";
  if (count > max) return `Select up to ${max} traces`;
  return undefined;
}

export function TracePicker({
  title,
  instruction,
  actionLabel,
  max,
  picked,
  onPick,
  onClose,
}: TracePickerProps) {
  const { project } = useOrganizationTeamProject();
  const isReady = useBorrowedExplorer({
    projectId: project?.id,
    selectedTraceIds: picked.map((trace) => trace.traceId),
  });
  const seen = useRef(new Map(picked.map((trace) => [trace.traceId, trace])));
  const selectedIds = useExplorerStore((s) => s.selection.traceIds);
  const clearSelection = useExplorerStore((s) => s.clearSelection);
  const [areSamples, setAreSamples] = useState(false);
  const count = isReady ? selectedIds.size : 0;

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={instruction}
      size="fit"
      placement="center"
      body="flush"
      bodyScroll="content"
      // The search's menus draw outside the window, and Langy may sit beside it.
      companion
      closeOnInteractOutside={false}
      // Escape closes the search's suggestions and menus; the window would take the picks along.
      closeOnEscape={false}
      footerDivider
      note={<SelectedCount count={count} max={max} onClear={clearSelection} />}
      primaryAction={{
        label: actionLabel,
        disabledReason: blockedBecause({ count, max, areSamples }),
        onClick: () =>
          onPick([...selectedIds].flatMap((traceId) => seen.current.get(traceId) ?? [])),
      }}
      data-testid="trace-picker"
    >
      <Box width="100vw" maxWidth="100%" height="calc(100dvh - 13rem)" minHeight={0}>
        {isReady && (
          <RowPickProvider value={true}>
            <PickerTable
              onSeen={(traces) => remember({ seen: seen.current, traces })}
              onSamples={setAreSamples}
            />
          </RowPickProvider>
        )}
      </Box>
    </Dialog>
  );
}

/** Keeps each listed trace, so one picked under another search still has its time. */
function remember({
  seen,
  traces,
}: {
  seen: Map<string, PickedTrace>;
  traces: readonly PickedTrace[];
}): void {
  for (const trace of traces) seen.set(trace.traceId, trace);
}

function SelectedCount({
  count,
  max,
  onClear,
}: {
  count: number;
  max: number;
  onClear: () => void;
}) {
  if (count === 0) {
    return (
      <Text textStyle="sm" color="fg.muted">
        Nothing selected yet. You can use up to {max} traces.
      </Text>
    );
  }
  return (
    <HStack gap={2}>
      <Text
        textStyle="sm"
        color={count > max ? "orange.fg" : "fg"}
        data-testid="trace-picker-count"
      >
        {count === 1 ? "1 trace selected" : `${count} traces selected`}
        {count > max ? `, ${max} at most` : ""}
      </Text>
      <Button size="xs" variant="ghost" onClick={onClear}>
        Clear
      </Button>
    </HStack>
  );
}

/** The Explorer's search, filters and table, kept running while the window is open. */
function PickerTable({
  onSeen,
  onSamples,
}: {
  onSeen: (traces: readonly PickedTrace[]) => void;
  onSamples: (areSamples: boolean) => void;
}) {
  useRollingTimeRange();
  useInstantEvalRunWatch();
  useDebouncedFilterCommit();
  const { data, isSamplePreview } = useTraceListQuery();
  useEffect(() => onSamples(isSamplePreview), [isSamplePreview, onSamples]);
  useEffect(() => {
    onSeen(
      data.map((trace) => ({
        traceId: trace.traceId,
        occurredAtMs: trace.timestamp,
        ...(trace.conversationId ? { conversationId: trace.conversationId } : {}),
      })),
    );
  }, [data, onSeen]);

  return (
    <DensityProvider>
      <Flex direction="column" height="full" bg="bg.surface" role="application" aria-label="Traces">
        <SearchBar />
        <Flex flex={1} minHeight={0} align="stretch" overflow="hidden">
          <FilterAside />
          <Flex direction="column" flex={1} minWidth={0} height="full">
            <PickerToolbar />
            <Box flex={1} minHeight={0} position="relative" bg="bg.card">
              <TraceTable />
              <InstantEvalProgressBanner />
            </Box>
          </Flex>
        </Flex>
        <ExplorerLangyActions />
      </Flex>
    </DensityProvider>
  );
}

function PickerToolbar() {
  const isCollapsed = useUIStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  return (
    <HStack
      paddingX={3}
      paddingY={1.5}
      gap={2}
      justify="space-between"
      borderBottomWidth="1px"
      borderColor="border.muted"
    >
      {isCollapsed ? (
        <Button size="xs" variant="outline" color="fg.subtle" onClick={toggleSidebar}>
          <PanelLeftOpen size={14} />
          Filters
        </Button>
      ) : (
        <span />
      )}
      <TimeRangePicker />
    </HStack>
  );
}
