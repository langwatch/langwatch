/**
 * The mapping half of the "Add to Dataset" drawer: which trace field fills which
 * dataset column, and what the rows will look like once it does.
 */
import type { WireOf } from "@langwatch/api/web";
import type {
  DatasetColumns,
  DatasetRecordEntry,
  DatasetWire,
  MappingState,
} from "@langwatch/dataset-contract";
import {
  Badge,
  Box,
  Field,
  HStack,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { Trace } from "@langwatch/trace-contract";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useTracesWithSpansByThreadIds } from "../../../behavior/reads/use-trace-mapping-reads.ts";
import { useDebouncedCallback } from "../../../behavior/use-debounced-callback.ts";
import { useOrganizationTeamProject } from "../../../behavior/use-organization-team-project.ts";
import { useUpdateDatasetMapping } from "../../../behavior/writes/use-trace-writes.ts";
import { DatasetRowsPreview } from "../../blocks/dataset/dataset-rows-preview.tsx";
import { ThreadMapping, type ThreadMappingState } from "../traces/thread-mapping.tsx";
import { TracesMapping } from "../traces/traces-mapping.tsx";

interface DatasetMappingPreviewProps {
  traces: Trace[];
  columnTypes: DatasetColumns;
  rowData: DatasetRecordEntry[];
  selectedDataset: Pick<WireOf<DatasetWire>, "id" | "columnTypes" | "mapping">;
  onEditColumns: () => void;
  onRowDataChange: (entries: DatasetRecordEntry[]) => void;
  paragraph?: string;
  setDatasetTriggerMapping?: (mapping: MappingState) => void;
  /** Portal target for the floating cell editor when hosted in a drawer. */
  editorPortalRef?: React.RefObject<HTMLDivElement | null>;
}

/** The two shapes a dataset's stored mapping can take on the wire. */
type StoredMapping = {
  traceMapping?: MappingState;
  threadMapping?: ThreadMappingState;
};

function ThreadMappingStatus({
  active,
  threadCount,
  loading,
  error,
  traceCount,
}: {
  active: boolean;
  threadCount: number;
  loading: boolean;
  error: boolean;
  traceCount: number | undefined;
}) {
  if (!active) return null;
  if (threadCount === 0) {
    return (
      <Badge colorPalette="gray" size="sm">
        No threads found
      </Badge>
    );
  }
  if (loading) return <Spinner size="xs" />;
  if (error) {
    return (
      <Badge colorPalette="red" size="sm">
        Error
      </Badge>
    );
  }
  if (traceCount === undefined) return null;
  return (
    <Badge colorPalette="blue" size="sm">
      {traceCount} traces
    </Badge>
  );
}

function MappingModeToggle({
  isThreadMapping,
  onChange,
  threadCount,
  loading,
  error,
  traceCount,
}: {
  isThreadMapping: boolean;
  onChange: (threadMapping: boolean) => void;
  threadCount: number;
  loading: boolean;
  error: boolean;
  traceCount: number | undefined;
}) {
  return (
    <HStack bg="bg.nested" borderRadius="md" padding="3px" gap={0}>
      <Box
        as="button"
        onClick={(event: React.MouseEvent) => {
          event.preventDefault();
          onChange(false);
        }}
        bg={!isThreadMapping ? "bg.card" : "transparent"}
        color={!isThreadMapping ? "fg" : "fg.muted"}
        fontWeight={!isThreadMapping ? "medium" : "normal"}
        borderRadius="sm"
        px={3}
        py={1}
        fontSize="sm"
        cursor="pointer"
        boxShadow={!isThreadMapping ? "xs" : "none"}
        transition="all 0.15s"
      >
        Current Trace
      </Box>
      <Box
        as="button"
        onClick={(event: React.MouseEvent) => {
          event.preventDefault();
          onChange(true);
        }}
        bg={isThreadMapping ? "bg.card" : "transparent"}
        color={isThreadMapping ? "fg" : "fg.muted"}
        fontWeight={isThreadMapping ? "medium" : "normal"}
        borderRadius="sm"
        px={3}
        py={1}
        fontSize="sm"
        cursor="pointer"
        boxShadow={isThreadMapping ? "xs" : "none"}
        transition="all 0.15s"
      >
        <HStack gap={1}>
          <Text>Thread</Text>
          <ThreadMappingStatus
            active={isThreadMapping}
            threadCount={threadCount}
            loading={loading}
            error={error}
            traceCount={traceCount}
          />
        </HStack>
      </Box>
    </HStack>
  );
}

/**
 * Provide interface for mapping trace or thread data to dataset columns.
 */
export function DatasetMappingPreview({
  traces,
  columnTypes,
  rowData,
  onEditColumns,
  onRowDataChange,
  paragraph,
  selectedDataset,
  setDatasetTriggerMapping,
  editorPortalRef,
}: DatasetMappingPreviewProps) {
  const [isThreadMapping, setIsThreadMapping] = useState(false);
  const [, setThreadMappingState] = useState<ThreadMappingState>();

  const { project } = useOrganizationTeamProject();

  // Extract thread_ids from traces
  const threadIds = useMemo(() => {
    const ids = traces.map((trace) => trace.metadata?.thread_id).filter((id): id is string => !!id);
    return Array.from(new Set(ids));
  }, [traces]);

  // Fetch all traces with matching thread_ids when thread mapping is enabled.
  // Corrections apply here too, so thread mode maps the corrected traces.
  const threadTraces = useTracesWithSpansByThreadIds({
    projectId: project?.id,
    threadIds,
    withEditOverlay: true,
    enabled: isThreadMapping,
  });

  // Use thread traces when thread mapping is enabled, otherwise use provided traces
  const tracesToUse = useMemo(() => {
    if (isThreadMapping && threadTraces.data) {
      return threadTraces.data;
    }
    return traces;
  }, [isThreadMapping, threadTraces.data, traces]);

  const updateStoredMapping_ = useUpdateDatasetMapping();
  const updateStoredMapping = useCallback(
    (mappingState: MappingState) => {
      updateStoredMapping_.mutate({
        projectId: project?.id ?? "",
        datasetId: selectedDataset.id,
        mapping: {
          mapping: mappingState.mapping,
          expansions: Array.from(mappingState.expansions),
        },
      });
    },
    [selectedDataset.id, project?.id, updateStoredMapping_],
  );

  const updateStoredThreadMapping = useCallback(
    (threadMapping: ThreadMappingState) => {
      updateStoredMapping_.mutate({
        projectId: project?.id ?? "",
        datasetId: selectedDataset.id,
        threadMapping: {
          mapping: threadMapping.mapping,
        },
      });
    },
    [selectedDataset.id, project?.id, updateStoredMapping_],
  );

  const debouncedUpdateThreadMapping = useDebouncedCallback(
    (newThreadMapping: ThreadMappingState) => {
      setThreadMappingState(newThreadMapping);
      updateStoredThreadMapping(newThreadMapping);
    },
    400,
  );

  // Clear thread mapping state and cancel pending updates when dataset changes
  useEffect(() => {
    setThreadMappingState(void 0);
    debouncedUpdateThreadMapping.cancel();
  }, [selectedDataset.id, debouncedUpdateThreadMapping]);

  const storedMapping = selectedDataset.mapping as StoredMapping | MappingState | null;

  // Get the current dataset's thread mapping
  const currentThreadMapping = useMemo(
    () => (storedMapping as StoredMapping | null)?.threadMapping,
    [storedMapping],
  );

  return (
    // Each heading gets a field of its own, holding nothing but its words. A
    // field describes one control and hands that control its id, so one wrapped
    // around this whole panel gave the same id to every expansion switch and
    // every preview checkbox under it, and a click on one went wherever the id
    // resolved first.
    <Box width="full" paddingY={4}>
      <HStack width="full" gap="16" align="start">
        <VStack align="start" maxWidth="50%" gap={4}>
          <Field.Root width="full">
            <HStack width="full" align="center" justify="space-between">
              <Field.Label margin={0}>Mapping</Field.Label>
            </HStack>
          </Field.Root>
          <MappingModeToggle
            isThreadMapping={isThreadMapping}
            onChange={setIsThreadMapping}
            threadCount={threadIds.length}
            loading={threadTraces.isLoading || threadTraces.isFetching}
            error={threadTraces.isError}
            traceCount={threadTraces.data?.length}
          />
          <Field.Root width="full">
            <Field.HelperText margin={0} textStyle="bodySm" marginBottom={2}>
              {isThreadMapping
                ? "Groups traces by thread and maps to dataset columns"
                : "Maps each trace individually to dataset columns"}
            </Field.HelperText>
          </Field.Root>

          {isThreadMapping ? (
            <ThreadMapping
              traces={tracesToUse}
              threadMapping={currentThreadMapping}
              targetFields={columnTypes.map(({ name }) => name)}
              setDatasetEntries={onRowDataChange}
              setThreadMapping={debouncedUpdateThreadMapping}
            />
          ) : (
            <TracesMapping
              traceMapping={
                (storedMapping as StoredMapping | null)?.traceMapping ??
                (storedMapping as MappingState | undefined) ??
                void 0
              }
              traces={tracesToUse}
              shouldApplyCorrections
              targetFields={columnTypes.map(({ name }) => name)}
              setDatasetEntries={onRowDataChange}
              setTraceMapping={(newMappingState) => {
                setDatasetTriggerMapping?.(newMappingState);
                updateStoredMapping(newMappingState);
              }}
            />
          )}
        </VStack>
        <DatasetRowsPreview
          rowData={rowData}
          columns={selectedDataset.columnTypes ?? []}
          onEditColumns={onEditColumns}
          onRowDataChange={onRowDataChange}
          paragraph={paragraph}
          editorPortalRef={editorPortalRef}
        />
      </HStack>
    </Box>
  );
}
