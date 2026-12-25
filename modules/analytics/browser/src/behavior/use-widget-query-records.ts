/**
 * Watches the queries a widget frame runs, for each one's completeness report, final failure and
 * last rows ("Export CSV" writes them), and changes nothing the frame sends. Also hands the frame
 * the answers kept from an earlier visit, and follows which still wait for their new one.
 */

import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import { type Dispatch, type SetStateAction, useCallback, useRef, useState } from "react";

import type { KeptAnswer } from "../features/dashboard-widget/behavior/use-kept-widget-answers.ts";
import {
  type EarlierAnswers,
  recordEarlierFailure,
  withoutEarlier,
} from "../model/dashboard-widget/earlier-answers.ts";
import {
  forgetMemoryRefusals,
  recordEarlierResult,
  recordQueryFailure,
  recordQueryResult,
  type WidgetQueryRecords,
} from "../model/dashboard-widget/widget-completeness.ts";
import {
  recordQueryExport,
  type WidgetExportPeriod,
  type WidgetQueryResults,
} from "../model/dashboard-widget/widget-export.ts";
import {
  type ChartFrameAnswerEarly,
  type ChartFrameExecuteQuery,
  toChartQueryErrorPayload,
} from "./frame-bridge.ts";

type Asked = Pick<Parameters<ChartFrameExecuteQuery>[0], "queryName" | "params">;

/** One query with one set of parameters: a widget may ask the same query twice, apart. */
const askedKey = ({ queryName, params }: Asked) => JSON.stringify([queryName, params]);

/** Records a failed run against only what it still speaks for: a newer run speaks for the rest. */
function recordFailedRun({
  error,
  queryName,
  asked,
  speaksForAsked,
  speaksForQuery,
  setEarlier,
  setRecords,
}: {
  error: ChartQueryError;
  queryName: string;
  asked: string;
  speaksForAsked: boolean;
  speaksForQuery: boolean;
  setEarlier: Dispatch<SetStateAction<EarlierAnswers>>;
  setRecords: Dispatch<SetStateAction<WidgetQueryRecords>>;
}): void {
  if (speaksForAsked) {
    setEarlier((shown) => recordEarlierFailure({ earlier: shown, asked, error }));
  }
  if (speaksForQuery) {
    setRecords((previous) => recordQueryFailure({ records: previous, queryName, error }));
  }
}

export function useWidgetQueryRecords({
  executeQuery,
  readEarlier,
  timeWindow,
}: {
  executeQuery: ChartFrameExecuteQuery;
  /** What a query was last answered with, on this visit to the board or an earlier one. */
  readEarlier: (asked: Asked) => KeptAnswer | undefined;
  /** The period `executeQuery` runs over, which a kept result is stamped with. */
  timeWindow: WidgetExportPeriod;
}) {
  const [records, setRecords] = useState<WidgetQueryRecords>({});
  const [results, setResults] = useState<WidgetQueryResults>({});
  // The latest run of each query: an older run that settles after it no longer speaks for it.
  const runs = useRef({ count: 0, latest: new Map<string, number>() });
  // The same, by query and parameters, since one query may be asked with several.
  const askedRuns = useRef(new Map<string, number>());
  const [earlier, setEarlier] = useState<EarlierAnswers>({});
  // Whether the frame has asked anything yet: until then an earlier answer cannot be drawn.
  const [hasAsked, setHasAsked] = useState(false);

  const answerEarly: ChartFrameAnswerEarly = useCallback(
    ({ acceptsEarlier, ...query }) => {
      setHasAsked(true);
      const kept = acceptsEarlier ? readEarlier(query) : void 0;
      if (!kept) return void 0;
      const { completeness } = kept.result;
      const { queryName } = query;
      setRecords((previous) => recordEarlierResult({ records: previous, queryName, completeness }));
      setEarlier((previous) => ({
        ...previous,
        [askedKey(query)]: { answeredAt: kept.answeredAt, attempts: 0, hasFailed: false },
      }));
      return kept.result;
    },
    [readEarlier],
  );

  const watchedExecuteQuery: ChartFrameExecuteQuery = useCallback(
    async (args) => {
      const run = ++runs.current.count;
      runs.current.latest.set(args.queryName, run);
      const asked = askedKey(args);
      askedRuns.current.set(asked, run);
      const speaksForAsked = () => !args.signal.aborted && askedRuns.current.get(asked) === run;
      const superseded = () =>
        args.signal.aborted || runs.current.latest.get(args.queryName) !== run;
      try {
        const result = await executeQuery(args);
        if (speaksForAsked()) setEarlier((shown) => withoutEarlier({ earlier: shown, asked }));
        if (superseded()) return result;
        setRecords((previous) =>
          recordQueryResult({
            records: previous,
            queryName: args.queryName,
            completeness: result.completeness,
          }),
        );
        setResults((previous) =>
          recordQueryExport({
            results: previous,
            queryName: args.queryName,
            result,
            period: timeWindow,
          }),
        );
        return result;
      } catch (error) {
        recordFailedRun({
          error: toChartQueryErrorPayload(error),
          queryName: args.queryName,
          asked,
          speaksForAsked: speaksForAsked(),
          speaksForQuery: !superseded(),
          setEarlier,
          setRecords,
        });
        throw error;
      }
    },
    [executeQuery, timeWindow],
  );

  /** Forgets every answer, for a Retry that starts the widget over. */
  const reset = useCallback(() => {
    runs.current.latest.clear();
    askedRuns.current.clear();
    setRecords({});
    setResults({});
    setEarlier({});
  }, []);

  /** Starts every memory-refusal streak over, for a member's refresh of a paused widget. */
  const forgetRefusals = () => setRecords(forgetMemoryRefusals);

  return {
    executeQuery: watchedExecuteQuery,
    answerEarly,
    earlier,
    hasAsked,
    records,
    results,
    reset,
    forgetRefusals,
  };
}
