import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, Text, VStack } from "@langwatch/design-system/primitives";
import { VersionList } from "@langwatch/design-system/version-list";
/**
 * An evaluation's evaluator versions, newest first, with the labels each carries. Compare shows
 * what a version changed against the one before it, read the way the prompt history reads.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { toEpochMs } from "@langwatch/time";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { evaluatorVersionChanges } from "../../model/online-evaluation-version-diff.ts";
import { VersionChanges } from "../elements/version-changes.tsx";

export function VersionHistoryDialog({
  open,
  onClose,
  projectId,
  evaluatorId,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  evaluatorId: string;
}) {
  const query = monitorApi.evaluators.listVersions.useQuery(
    { projectId, evaluatorId },
    { enabled: open },
  );
  const [comparing, setComparing] = useState<number | undefined>(undefined);
  const versions = query.data?.versions ?? [];
  const shown = versions.find((row) => row.version === comparing);
  const previous = shown
    ? versions
        .filter((row) => row.version < shown.version)
        .toSorted((a, b) => b.version - a.version)[0]
    : undefined;

  return (
    <Dialog
      open={open}
      onClose={() => {
        setComparing(undefined);
        onClose();
      }}
      title={shown ? `What v${shown.version} changed` : "Versions"}
      size="md"
      cancelLabel="Close"
      loading={query.isLoading}
      {...(query.isError
        ? {
            error: {
              title: "Couldn't load the versions.",
              onRetry: () => void query.refetch(),
            },
          }
        : {})}
      data-testid="version-history"
    >
      {shown ? (
        <VStack align="stretch" gap={3}>
          <Button
            size="xs"
            variant="ghost"
            alignSelf="start"
            onClick={() => setComparing(undefined)}
          >
            <ArrowLeft size={14} /> All versions
          </Button>
          <Text textStyle="xs" color="fg.muted">
            {previous ? `Against v${previous.version}` : "The first version"}
            {shown.commitMessage ? `: ${shown.commitMessage}` : ""}
          </Text>
          <VersionChanges changes={evaluatorVersionChanges({ before: previous, after: shown })} />
        </VStack>
      ) : (
        <VersionList
          data-testid="evaluation-versions"
          versions={versions.map((row) => ({
            id: row.id,
            version: row.version,
            labels: row.labels,
            commitMessage: row.commitMessage,
            author: row.author,
            authorKind: row.authorKind,
            createdAtLabel: formatTimeAgo(toEpochMs(row.createdAt)) ?? "",
          }))}
          renderActions={(row) =>
            row.version > 1 ? (
              <Button
                size="2xs"
                variant="ghost"
                onClick={() => setComparing(row.version)}
                aria-label={`Compare v${row.version} with the version before`}
              >
                Compare
              </Button>
            ) : null
          }
        />
      )}
    </Dialog>
  );
}
