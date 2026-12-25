/**
 * Finished erasure requests whose traces still have rows, counted and erased again (ADR-217 §9).
 * Staff reach it through an audited ops function; no route does.
 * Spec: modules/trace/specs/trace-removal.feature
 */

export type TraceErasureRepeatInput = Readonly<{
  organizationId: string;
  /** One of the projects its requests named; every one of them when left out. */
  projectId?: string | undefined;
  /** Files the erasures again; left out or false only counts. */
  start?: boolean | undefined;
  /** Also repeats traces with no row left here: another module's rows are not counted. */
  everyTrace?: boolean | undefined;
  /** Where the previous answer stopped. */
  cursor?: string | undefined;
}>;

export type TraceErasureRepeatAnswer = Readonly<{
  /** Traces of finished requests looked at in this call. */
  checkedTraces: number;
  /** Per project, the checked traces that still have rows in trace's own tables or its events. */
  projects: { projectId: string; traces: number; rows: number }[];
  /** Per finished request, the traces a repeat erases again, and the request that repeats it. */
  requests: { requestId: string; traces: number; repeatedAs: string | null }[];
  /** Set while traces are left to check. */
  nextCursor: string | null;
}>;

export type TraceErasureRepeatApi = Readonly<{
  /** Requests still erasing, or failed, are left out: one finishes, the other has a retry. */
  repeatErasures(input: TraceErasureRepeatInput): Promise<TraceErasureRepeatAnswer>;
}>;
