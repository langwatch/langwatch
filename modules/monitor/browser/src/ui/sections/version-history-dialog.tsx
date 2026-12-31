import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { DeployLabelSelect } from "@langwatch/design-system/deploy-label-select";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { VersionList } from "@langwatch/design-system/version-list";
/**
 * An evaluation's evaluator versions, newest first, with the labels each carries. Compare shows
 * what a version changed against the one before it, read the way the prompt history reads. An
 * evaluation runs the latest version; pinning it to a label is tucked under Pin a version.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { toEpochMs } from "@langwatch/time";
import { ArrowLeft, Pin } from "lucide-react";
import { useState } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { evaluatorVersionChanges } from "../../model/online-evaluation-version-diff.ts";
import { VersionChanges } from "../elements/version-changes.tsx";

/** The label the evaluation follows, and the labels it can be pinned to. */
export type UsesVersion = Readonly<{
  value: string | undefined;
  onChange: (label: string | undefined) => void;
  labels: { label: string; version: number }[];
  latestVersion: number | null;
}>;

/** Hidden until asked for, or until the evaluation already follows a label. */
function PinVersion({ uses }: { uses: UsesVersion }) {
  const [isOpen, setIsOpen] = useState(uses.value !== undefined);
  if (!isOpen) {
    return (
      <Button
        size="2xs"
        variant="ghost"
        alignSelf="start"
        onClick={() => setIsOpen(true)}
        data-testid="pin-version-open"
      >
        <Pin size={12} /> Pin a version
      </Button>
    );
  }
  return (
    <HStack gap={3} flexWrap="wrap" data-testid="pin-version">
      <DeployLabelSelect
        aria-label="Uses version"
        value={uses.value}
        onChange={uses.onChange}
        labels={uses.labels}
        latestVersion={uses.latestVersion}
        data-testid="uses-version"
      />
      {uses.value && (
        <Text textStyle="xs" color="fg.muted">
          Follows {uses.value} once you save; a removed label runs the latest version.
        </Text>
      )}
    </HStack>
  );
}

export function VersionHistoryDialog({
  open,
  onClose,
  projectId,
  evaluatorId,
  uses,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  evaluatorId: string;
  uses?: UsesVersion | undefined;
}) {
  const isJudgeRouted = useMonitorHost().isJudgeRouted() === true;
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
          <VersionChanges
            changes={evaluatorVersionChanges({ isJudgeRouted, before: previous, after: shown })}
          />
        </VStack>
      ) : (
        <VStack align="stretch" gap={3}>
          {uses && <PinVersion uses={uses} />}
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
        </VStack>
      )}
    </Dialog>
  );
}
