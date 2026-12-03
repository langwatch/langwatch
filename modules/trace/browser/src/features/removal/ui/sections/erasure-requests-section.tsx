import {
  Alert,
  Button,
  HStack,
  Skeleton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Download, FileCheck } from "lucide-react";

import { downloadCsv, printRecord, recordCsvFilename } from "../../behavior/record-export.ts";
import { traceRemovalApi } from "../../behavior/trace-removal-api.ts";
import { useRetryErasure } from "../../behavior/use-trace-removal.ts";
import { type ErasureRow, recordCsv, requestsCsv } from "../../model/erasure-request-format.ts";
import { ErasureRecordDrawer } from "../blocks/erasure-record-drawer.tsx";
import { ErasureRequestsTable } from "../blocks/erasure-requests-table.tsx";

/**
 * The request history and the record drawer the `request` address key opens. Status moves on
 * its own: the reads are refreshed by the erasure's read hints, not by polling.
 */
export function ErasureRequestsSection({
  organizationId,
  organizationName,
  openRequestId,
  onOpenRequest,
}: {
  organizationId: string;
  organizationName: string | undefined;
  openRequestId: string | undefined;
  onOpenRequest: (requestId: string | undefined) => void;
}) {
  const list = traceRemovalApi.traceRemoval.listErasureRequests.useQuery({ organizationId });
  const record = traceRemovalApi.traceRemoval.getErasureRequest.useQuery(
    { organizationId, requestId: openRequestId ?? "" },
    { enabled: !!openRequestId },
  );
  const rows = list.data?.requests ?? [];
  const retry = useRetryErasure({ organizationId });

  return (
    <VStack align="stretch" gap={3} width="full">
      <HStack align="start">
        <VStack align="start" gap={0}>
          <HStack gap={2}>
            <FileCheck size={16} />
            <Text fontWeight="semibold">Requests</Text>
          </HStack>
          <Text textStyle="sm" color="fg.muted">
            Every GDPR erasure request in {organizationName ?? "your organization"}, newest first.
          </Text>
        </VStack>
        <Spacer />
        <Button
          size="xs"
          variant="ghost"
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv({ filename: "gdpr-erasure-requests.csv", content: requestsCsv({ rows }) })
          }
        >
          <Download size={14} />
          Export CSV
        </Button>
      </HStack>
      <RequestsBody
        isLoading={list.isLoading}
        isError={list.isError}
        onRetry={() => void list.refetch()}
        rows={rows}
        onOpenRecord={onOpenRequest}
        onRetryRequest={(requestId) => retry.run({ requestId })}
        retryingRequestId={retry.pendingRequestId}
      />
      {openRequestId && (
        <ErasureRecordDrawer
          requestId={openRequestId}
          detail={record.data}
          loading={record.isLoading}
          error={record.isError}
          onRetry={() => void record.refetch()}
          onRetryErasure={() => retry.run({ requestId: openRequestId })}
          isRetryingErasure={retry.pendingRequestId === openRequestId}
          onClose={() => onOpenRequest(undefined)}
          onDownloadPdf={() => record.data && printRecord({ detail: record.data })}
          onDownloadCsv={() =>
            record.data &&
            downloadCsv({
              filename: recordCsvFilename({ requestId: openRequestId }),
              content: recordCsv({ detail: record.data }),
            })
          }
        />
      )}
    </VStack>
  );
}

function RequestsBody({
  isLoading,
  isError,
  onRetry,
  rows,
  onOpenRecord,
  onRetryRequest,
  retryingRequestId,
}: {
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  rows: ErasureRow[];
  onOpenRecord: (requestId: string) => void;
  onRetryRequest: (requestId: string) => void;
  retryingRequestId: string | undefined;
}) {
  if (isLoading) {
    return (
      <VStack align="stretch" gap={2}>
        <Skeleton height="36px" />
        <Skeleton height="36px" />
        <Skeleton height="36px" />
      </VStack>
    );
  }
  if (isError) {
    return (
      <Alert.Root status="error" size="sm">
        <Alert.Indicator />
        <Alert.Title>Couldn't load the requests</Alert.Title>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </Alert.Root>
    );
  }
  return (
    <ErasureRequestsTable
      rows={rows}
      onOpenRecord={onOpenRecord}
      onRetryRequest={onRetryRequest}
      retryingRequestId={retryingRequestId}
    />
  );
}
