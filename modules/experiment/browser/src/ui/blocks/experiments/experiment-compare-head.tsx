import { Link } from "@langwatch/browser-host/link";
import { Button, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";

import type { CompareColumn } from "../../../model/experiments/experiment-compare-column.ts";
import { shortDay } from "../../../model/experiments/experiment-list-row.ts";

const STATE_TEXT: Record<Exclude<CompareColumn["state"], "ready" | "loading">, string> = {
  failed: "Could not load its runs",
  "setup-failed": "Could not load its setup",
  "no-runs": "No runs yet",
  "no-finished-run": "No finished run",
};

/** A column's heading: the experiment as a link, and which run it shows or why it shows none. */
export function ExperimentCompareHead({
  column,
  href,
  nowMs,
  onRetry,
}: {
  column: CompareColumn;
  href: string;
  nowMs: number;
  onRetry: () => void;
}) {
  return (
    <VStack align="start" gap={0} minWidth={0}>
      <Link
        href={href}
        title={column.name}
        fontWeight="medium"
        lineClamp={2}
        wordBreak="break-word"
      >
        {column.name}
      </Link>
      {column.state === "ready" && column.startedAt !== undefined && (
        <Text textStyle="caption" color="fg.muted" fontWeight="normal">
          Run #{column.runNumber}, {shortDay({ epochMs: column.startedAt, nowMs })}
        </Text>
      )}
      {column.state === "ready" && column.scoredNote && (
        <Text textStyle="caption" color="fg.muted" fontWeight="normal">
          {column.scoredNote}
        </Text>
      )}
      {column.state === "ready" && column.newerRunNotFinished && (
        <Text textStyle="caption" color="fg.muted" fontWeight="normal">
          A newer run did not finish
        </Text>
      )}
      {column.state === "loading" && <Skeleton height="12px" width="80px" />}
      {column.state !== "ready" && column.state !== "loading" && (
        <Text textStyle="caption" color="fg.muted" fontWeight="normal">
          {STATE_TEXT[column.state]}
        </Text>
      )}
      {(column.state === "failed" || column.state === "setup-failed") && (
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      )}
    </VStack>
  );
}
