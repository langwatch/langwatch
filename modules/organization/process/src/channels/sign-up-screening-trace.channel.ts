import type { RecordSpanCommandData } from "@langwatch/trace-contract";

/** Where a screening's outcome span goes: the screening prompt project's traces (ADR-223). */
export abstract class SignUpScreeningTraceChannel {
  abstract record(span: RecordSpanCommandData): Promise<void>;
}
