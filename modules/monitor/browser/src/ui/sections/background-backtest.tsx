/**
 * A backtest the worker judges, in the Backtest pane: its progress with Stop, how it ended, its
 * agreement and cost, and its rows a page at a time.
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import { Pagination } from "@langwatch/design-system/pagination";
import {
  Box,
  Button,
  HStack,
  Progress,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  ONLINE_EVALUATION_BACKTEST_RUN_LIST_ROWS,
  type OnlineEvaluationBacktestRun,
  type OnlineEvaluationBacktestRunRow,
} from "@langwatch/evaluation-contract";
import { TraceListRowToken } from "@langwatch/trace-client";
import { useState } from "react";

import {
  type BackgroundBacktest,
  type BackgroundBacktestInput,
  useBackgroundBacktestRows,
} from "../../behavior/use-background-backtest.ts";
import {
  backgroundAgreementLineOf,
  backgroundHeadingOf,
  backgroundProgressLineOf,
  backgroundTallyLineOf,
  backgroundUncomparedLineOf,
  isBacktestActive,
} from "../../model/online-evaluation-background-backtest.ts";
import { backtestCodeWordsOf } from "../../model/online-evaluation-backtest.ts";
import { budgetWordsOf } from "../../model/online-evaluation-test-budget.ts";
import { testRowLinesOf } from "../../model/online-evaluation-test-row.ts";
import {
  BacktestNotice,
  BacktestRowList,
  DatasetVerdictRow,
  DisagreesChoice,
  TraceVerdict,
} from "../blocks/backtest-verdicts.tsx";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** Why the run ended early; nothing while it runs, or when it finished or a member stopped it. */
function EndNotice({ run }: { run: OnlineEvaluationBacktestRun }) {
  if (run.status === "failed") {
    return (
      <BacktestNotice
        status="error"
        words={backtestCodeWordsOf(run.errorCode)}
        testId="background-backtest-failed"
      />
    );
  }
  if (run.status !== "stopped" || run.spentBudget === null) return null;
  const { name: budget, resumesAt } = run.spentBudget;
  return (
    <BacktestNotice
      status="warning"
      words={budgetWordsOf({ budget, resumesAt })}
      testId="backtest-stopped"
    />
  );
}

function TraceRow({ row }: { row: OnlineEvaluationBacktestRunRow }) {
  const conversationId = row.conversationId ?? undefined;
  const lines = testRowLinesOf({
    traceId: row.rowId,
    conversationId,
    variables: row.excerpt === null ? {} : { input: row.excerpt },
  });
  const end = <TraceVerdict verdict={row} />;
  return (
    <Box
      paddingX={3}
      paddingY={1.5}
      borderBottomWidth="1px"
      borderColor="border.muted"
      _last={{ borderBottomWidth: 0 }}
      data-testid={`backtest-row-${row.rowId}`}
    >
      <Lent
        of={TraceListRowToken}
        props={{
          traceId: row.rowId,
          opens: conversationId === undefined ? "trace" : "conversation",
          trailing: end,
        }}
        fallback={
          <HStack gap={2}>
            <Text flex={1} minWidth={0} textStyle="sm" fontWeight="medium" truncate>
              {lines.title}
            </Text>
            {end}
          </HStack>
        }
      />
    </Box>
  );
}

function RunRows({
  projectId,
  background,
  run,
}: {
  projectId: string;
  background: BackgroundBacktest;
  run: OnlineEvaluationBacktestRun;
}) {
  const [isOnly, setIsOnly] = useState(false);
  const [page, setPage] = useState(1);
  const only = isOnly ? "disagrees" : "all";
  const listed = useBackgroundBacktestRows({ projectId, background, only, page });
  if (run.judged === 0) return null;
  const { rows = [], hasMore = false } = listed.data ?? {};
  return (
    <VStack align="stretch" gap={2}>
      <DisagreesChoice
        count={run.agreement.compared - run.agreement.matched}
        isOnly={isOnly}
        onChange={(next) => {
          setIsOnly(next);
          setPage(1);
        }}
      />
      {listed.isError && (
        <BacktestNotice
          status="error"
          words="Couldn't load the verdicts."
          onRetry={() => void listed.refetch()}
          testId="backtest-rows-failed"
        />
      )}
      {listed.isLoading && <Skeleton height="120px" borderRadius="md" />}
      {rows.length > 0 && (
        <BacktestRowList>
          {rows.map((row) =>
            run.source === "traces" ? (
              <TraceRow key={row.rowId} row={row} />
            ) : (
              <DatasetVerdictRow
                key={row.rowId}
                rowId={row.rowId}
                title={row.excerpt ?? `Row ${row.rowId}`}
                verdict={row}
              />
            ),
          )}
        </BacktestRowList>
      )}
      {(page > 1 || hasMore) && (
        <Pagination
          page={page}
          pageSize={ONLINE_EVALUATION_BACKTEST_RUN_LIST_ROWS}
          onPageChange={setPage}
          hasMore={hasMore}
          isLoading={listed.isLoading}
        />
      )}
    </VStack>
  );
}

/** Said when the run cannot be read, or still is not there a minute after its start. */
function ReadNotice({ background }: { background: BackgroundBacktest }) {
  if (background.isUnread) {
    return (
      <BacktestNotice
        status="error"
        words="Couldn't read the backtest."
        onRetry={background.retryRead}
        testId="background-backtest-unread"
      />
    );
  }
  if (!background.isLate) return null;
  return (
    <BacktestNotice
      status="warning"
      words="The backtest has not started yet. Check again later."
      onRetry={background.retryRead}
      testId="background-backtest-late"
    />
  );
}

export function BackgroundBacktestRun({
  projectId,
  background,
  draft,
  noun,
  canViewCost,
}: {
  projectId: string;
  background: BackgroundBacktest;
  /** The draft in the editor now, which the run may not have judged with. */
  draft: BackgroundBacktestInput["draft"];
  /** What one row is called: "rows", "traces" or "conversations". */
  noun: string;
  canViewCost: boolean;
}) {
  const { run } = background;
  if (run === undefined) {
    if (!background.isStarting) return <ReadNotice background={background} />;
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="background-backtest-starting">
        Starting the backtest.
      </Text>
    );
  }
  const isActive = isBacktestActive(run);
  const agreement = backgroundAgreementLineOf(run);
  const tally = backgroundTallyLineOf(run);
  const cost = canViewCost && run.costUsd !== null ? `Cost ${USD.format(run.costUsd)}.` : "";
  const late = run.hasLateCosts ? "Some calls ran out of time." : "";
  return (
    <VStack align="stretch" gap={2} data-testid="background-backtest">
      <HStack justify="space-between" gap={2}>
        <Text textStyle="xs" fontWeight="semibold" truncate>
          {backgroundHeadingOf({ run, draft })}
        </Text>
        {isActive && (
          <Button
            size="xs"
            variant="outline"
            bg="bg.panel"
            flexShrink={0}
            onClick={background.stop}
            disabled={background.isStopping}
            data-testid="stop-backtest"
          >
            Stop
          </Button>
        )}
      </HStack>
      {isActive && (
        <Progress.Root
          value={(run.judged / run.total) * 100}
          size="xs"
          colorPalette="orange"
          aria-label="Backtest progress"
        >
          <Progress.Track>
            <Progress.Range />
          </Progress.Track>
        </Progress.Root>
      )}
      <Text textStyle="xs" color="fg.muted" data-testid="background-backtest-progress">
        {[backgroundProgressLineOf({ run, noun }), backgroundUncomparedLineOf(run), late, cost]
          .filter(Boolean)
          .join(" ")}
      </Text>
      <EndNotice run={run} />
      <ReadNotice background={background} />
      {background.stopError !== undefined && isActive && (
        <BacktestNotice
          status="error"
          words="Couldn't stop the backtest. Try again."
          testId="background-backtest-stop-failed"
        />
      )}
      {agreement !== "" && (
        <Text textStyle="xs" fontWeight="semibold" data-testid="backtest-agreement">
          {agreement}
        </Text>
      )}
      {tally !== "" && (
        <Text textStyle="xs" color="fg.muted" data-testid="background-backtest-tally">
          {tally}
        </Text>
      )}
      <RunRows key={run.backtestId} projectId={projectId} background={background} run={run} />
    </VStack>
  );
}
