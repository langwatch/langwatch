/**
 * Your traces with sample data in their place: made-up rows, marked as such, that the evaluation
 * is tried on. Every value can be changed, and the member's own traces are one click back.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Link } from "@langwatch/browser-host/link";
import {
  Badge,
  Button,
  HStack,
  Skeleton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { ArrowLeft, Play } from "lucide-react";
import { useState } from "react";

import type { SampleData } from "../../behavior/use-sample-data.ts";
import { datasetValuesOf, type JudgeTestRow } from "../../model/judge-test-rows.ts";
import type { VerdictReading } from "../../model/judge-verdict.ts";
import { canAskAgain } from "../../model/langy-retry.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { JudgeTestRowDetails } from "../blocks/judge-test-row-details.tsx";
import { JudgeTestSummary } from "../blocks/judge-test-summary.tsx";
import { JudgeTestTable } from "../blocks/judge-test-table.tsx";
import { TestItMenu } from "../blocks/test-it-menu.tsx";

/** The refusals that a change of the project's models clears. */
const MODEL_REFUSALS: ReadonlySet<string> = new Set([
  "model_not_configured",
  "model_execution_unavailable",
  "model_restricted_for_feature",
  "model_provider_disabled",
  "model_provider_unavailable",
  "no_provider_configured",
]);

function MakeFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const isModel = MODEL_REFUSALS.has(readHandledError(error)?.code ?? "");
  return (
    <VStack align="stretch" gap={2} data-testid="sample-failed">
      <HandledErrorAlert error={error} {...(!isModel && canAskAgain(error) ? { onRetry } : {})} />
      {isModel && (
        <HStack gap={2}>
          <Button asChild size="xs" variant="outline">
            <Link href="/settings/model-providers" isExternal>
              Choose a model
            </Link>
          </Button>
          <Button size="xs" variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        </HStack>
      )}
    </VStack>
  );
}

/** One row in full; undefined when none is open. */
function OpenedRow({
  sample,
  openId,
  variables,
  reading,
  isBlocked,
  onOpen,
}: {
  sample: SampleData;
  openId: string;
  variables: readonly string[];
  reading: VerdictReading;
  isBlocked: boolean;
  onOpen: (rowId: string | undefined) => void;
}) {
  const host = useMonitorHost();
  const at = sample.rows.findIndex(({ row }) => row.id === openId);
  const opened = sample.rows[at];
  if (!opened) return null;
  const addToDataset = (row: JudgeTestRow) =>
    host.addToDataset([datasetValuesOf({ row, variables })]);
  return (
    <JudgeTestRowDetails
      answered={opened}
      position={at + 1}
      total={sample.rows.length}
      variables={variables}
      reading={reading}
      runBlocked={isBlocked || sample.isRunning}
      onStep={(by) => onOpen(sample.rows[at + by]?.row.id)}
      onClose={() => onOpen(undefined)}
      onRun={() => sample.run([opened.row])}
      {...(host.hasPermission("datasets:create")
        ? { onAddToDataset: () => addToDataset(opened.row) }
        : {})}
    />
  );
}

export function SampleDataRows({
  sample,
  variables,
  reading,
  blockedReason,
  sampleBlockedReason,
}: {
  sample: SampleData;
  variables: readonly string[];
  reading: VerdictReading;
  /** Why the draft cannot be run, shared with Your traces. */
  blockedReason: string | undefined;
  /** Why no other rows can be made now. */
  sampleBlockedReason: string | undefined;
}) {
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const isOpen = sample.rows.some(({ row }) => row.id === openId);
  const standing = sample.rows.flatMap(({ answer }) => (answer && !answer.isStale ? [answer] : []));
  const make = () => {
    setOpenId(undefined);
    sample.make();
  };
  return (
    <VStack align="stretch" gap={2.5} data-testid="sample-data">
      <HStack gap={2} minHeight="32px">
        <Badge colorPalette="purple">Sample data</Badge>
        <Button
          size="xs"
          variant="ghost"
          color="fg.muted"
          onClick={() => sample.show("traces")}
          data-testid="sample-back"
        >
          <ArrowLeft size={12} /> Back to your traces
        </Button>
        <Spacer />
        <Button
          size="xs"
          variant="outline"
          bg="bg.panel"
          flexShrink={0}
          onClick={() => sample.run()}
          loading={sample.isRunning}
          disabled={blockedReason !== undefined || sample.rows.length === 0}
          data-testid="run-sample"
        >
          <Play size={12} /> Test it
        </Button>
        <TestItMenu
          label="Generate other sample data"
          blockedReason={sampleBlockedReason}
          isMaking={sample.isMaking}
          onMake={make}
        />
      </HStack>
      {blockedReason !== undefined && (
        <Text textStyle="xs" color="fg.muted" data-testid="test-blocked">
          {blockedReason}
        </Text>
      )}
      {sample.isMaking && (
        <VStack align="stretch" gap={1.5} data-testid="sample-making">
          {Array.from({ length: 5 }, (_unused, index) => (
            <Skeleton key={index} height="40px" borderRadius="md" />
          ))}
        </VStack>
      )}
      {sample.makeError !== undefined && <MakeFailure error={sample.makeError} onRetry={make} />}
      {sample.runError !== undefined && (
        <HandledErrorAlert
          error={sample.runError}
          fallbackTitle="Couldn't run the test."
          onRetry={() => sample.run()}
        />
      )}
      {isOpen && openId !== undefined && (
        <OpenedRow
          sample={sample}
          openId={openId}
          variables={variables}
          reading={reading}
          isBlocked={blockedReason !== undefined}
          onOpen={setOpenId}
        />
      )}
      {!isOpen && sample.rows.length > 0 && (
        <>
          <JudgeTestSummary
            answers={standing}
            reading={reading}
            totals={sample.totals}
            planWords=""
          />
          <JudgeTestTable
            rows={sample.rows}
            variables={variables}
            columnSource={() => null}
            hasExpected={false}
            reading={reading}
            isLoading={false}
            onEdit={sample.edit}
            onOpen={setOpenId}
          />
        </>
      )}
    </VStack>
  );
}
