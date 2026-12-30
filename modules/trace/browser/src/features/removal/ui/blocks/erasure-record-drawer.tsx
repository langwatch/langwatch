import { Drawer } from "@langwatch/design-system/drawer";
import { Alert, Button, HStack, List, Text, VStack } from "@langwatch/design-system/primitives";
import { SmallLabel } from "@langwatch/design-system/small-label";
import { SummaryList, SummaryListItem } from "@langwatch/design-system/summary-list";
import { Info, RotateCcw } from "lucide-react";

import {
  describeTimelineEntry,
  type ErasureDetail,
  RECORD_NOTES,
  recordFields,
} from "../../model/erasure-request-format.ts";
import { FAILED_REQUEST_NOTE, formatDayTime, requestLabel } from "../../model/removal-copy.ts";
import { ErasureStatusChip } from "../elements/erasure-status-chip.tsx";

/** One erasure request as an auditor reads it: who, when, what, how many and each step. */
export function ErasureRecordDrawer({
  requestId,
  detail,
  loading,
  error,
  onRetry,
  onRetryErasure,
  isRetryingErasure,
  onClose,
  onDownloadPdf,
  onDownloadCsv,
}: {
  requestId: string;
  detail: ErasureDetail | undefined;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  /** Absent for a reader who may not retry; the failed note then shows without the button. */
  onRetryErasure?: (() => void) | undefined;
  isRetryingErasure?: boolean;
  onClose: () => void;
  onDownloadPdf: () => void;
  onDownloadCsv: () => void;
}) {
  const fields = detail ? recordFields({ detail }).filter(([label]) => label !== "Request") : [];
  return (
    <Drawer
      title={`GDPR erasure request ${requestLabel({ requestId })}`}
      onClose={onClose}
      size="md"
      loading={loading}
      error={error ? { title: "Couldn't load this request", onRetry } : undefined}
      footer={
        detail
          ? {
              primaryAction: { label: "Download PDF", onClick: onDownloadPdf },
              secondaryAction: { label: "CSV", onClick: onDownloadCsv },
            }
          : undefined
      }
    >
      {detail && (
        <VStack align="stretch" gap={6}>
          {detail.status === "failed" && (
            <Alert.Root status="error" size="sm" data-testid="erasure-failed-note">
              <Alert.Indicator />
              <Alert.Title fontWeight="normal">{FAILED_REQUEST_NOTE}</Alert.Title>
              {onRetryErasure && (
                <Button
                  size="xs"
                  variant="outline"
                  loading={isRetryingErasure}
                  onClick={onRetryErasure}
                >
                  <RotateCcw size={14} />
                  Retry
                </Button>
              )}
            </Alert.Root>
          )}
          <SummaryList>
            {fields.map(([label, value]) => (
              <SummaryListItem key={label} label={label}>
                {label === "Status" ? (
                  <ErasureStatusChip
                    status={detail.status}
                    progressPercent={detail.progressPercent}
                  />
                ) : (
                  value
                )}
              </SummaryListItem>
            ))}
          </SummaryList>
          <VStack align="stretch" gap={2}>
            <SmallLabel>Timeline</SmallLabel>
            <List.Root as="ol" gap={2} listStyle="none" margin={0}>
              {detail.timeline.map((entry) => (
                <List.Item key={`${entry.kind}-${entry.at}-${entry.projectId ?? ""}`}>
                  <HStack align="baseline" gap={3}>
                    <Text textStyle="xs" color="fg.muted" minWidth="120px" flexShrink={0}>
                      {formatDayTime({ at: entry.at })}
                    </Text>
                    <Text textStyle="sm">{describeTimelineEntry({ entry, detail })}</Text>
                  </HStack>
                </List.Item>
              ))}
            </List.Root>
          </VStack>
          <Alert.Root status="neutral" size="sm" data-testid="erasure-kept-note">
            <Alert.Indicator>
              <Info size={14} />
            </Alert.Indicator>
            <Alert.Title fontWeight="normal">
              <VStack align="start" gap={2}>
                {RECORD_NOTES.map((note) => (
                  <Text key={note}>{note}</Text>
                ))}
              </VStack>
            </Alert.Title>
          </Alert.Root>
        </VStack>
      )}
    </Drawer>
  );
}
