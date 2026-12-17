/**
 * Watches the queries a widget frame runs, so the host knows each one's completeness report,
 * whether it failed for good, and the rows it last returned, which "Export CSV" writes. Wraps
 * the executor the frame calls; changes nothing it sends.
 */

import { useCallback, useRef, useState } from "react";

import {
  forgetMemoryRefusals,
  recordQueryFailure,
  recordQueryResult,
  type WidgetQueryRecords,
} from "../model/dashboard-widget/widget-completeness.ts";
import {
  recordQueryExport,
  type WidgetExportPeriod,
  type WidgetQueryResults,
} from "../model/dashboard-widget/widget-export.ts";
import { type ChartFrameExecuteQuery, toChartQueryErrorPayload } from "./frame-bridge.ts";

export function useWidgetQueryRecords({
  executeQuery,
  timeWindow,
}: {
  executeQuery: ChartFrameExecuteQuery;
  /** The period `executeQuery` runs over, which a kept result is stamped with. */
  timeWindow: WidgetExportPeriod;
}) {
  const [records, setRecords] = useState<WidgetQueryRecords>({});
  const [results, setResults] = useState<WidgetQueryResults>({});
  // The latest run of each query: an older run that settles after it no longer speaks for it.
  const runs = useRef({ count: 0, latest: new Map<string, number>() });

  const watchedExecuteQuery: ChartFrameExecuteQuery = useCallback(
    async (args) => {
      const run = ++runs.current.count;
      runs.current.latest.set(args.queryName, run);
      const superseded = () =>
        args.signal.aborted || runs.current.latest.get(args.queryName) !== run;
      try {
        const result = await executeQuery(args);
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
        // A dropped or superseded run was not refused: a newer run speaks for the query.
        if (!superseded()) {
          setRecords((previous) =>
            recordQueryFailure({
              records: previous,
              queryName: args.queryName,
              error: toChartQueryErrorPayload(error),
            }),
          );
        }
        throw error;
      }
    },
    [executeQuery, timeWindow],
  );

  /** Forgets every answer, for a Retry that starts the widget over. */
  const reset = useCallback(() => {
    runs.current.latest.clear();
    setRecords({});
    setResults({});
  }, []);

  /** Starts every memory-refusal streak over, for a member's refresh of a paused widget. */
  const forgetRefusals = () => setRecords(forgetMemoryRefusals);

  return { executeQuery: watchedExecuteQuery, records, results, reset, forgetRefusals };
}
