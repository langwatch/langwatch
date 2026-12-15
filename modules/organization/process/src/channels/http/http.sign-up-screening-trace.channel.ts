import type { RecordSpanCommandData, TraceApi } from "@langwatch/trace-contract";

import { SignUpScreeningTraceChannel } from "../sign-up-screening-trace.channel.ts";

/** Records the span through trace's own ingress command in this process; bound, not a peer. */
export class HttpSignUpScreeningTraceChannel extends SignUpScreeningTraceChannel {
  static create({
    traces,
  }: {
    traces: Pick<TraceApi, "recordSpan">;
  }): HttpSignUpScreeningTraceChannel {
    return new HttpSignUpScreeningTraceChannel(traces);
  }

  private constructor(private readonly traces: Pick<TraceApi, "recordSpan">) {
    super();
  }

  record(span: RecordSpanCommandData): Promise<void> {
    return this.traces.recordSpan(span);
  }
}
