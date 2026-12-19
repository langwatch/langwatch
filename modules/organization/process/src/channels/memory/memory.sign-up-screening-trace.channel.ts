import type { RecordSpanCommandData } from "@langwatch/trace-contract";

import { SignUpScreeningTraceChannel } from "../sign-up-screening-trace.channel.ts";

/** Keeps each span it would have recorded, for a test to read. */
export class MemorySignUpScreeningTraceChannel extends SignUpScreeningTraceChannel {
  readonly recorded: RecordSpanCommandData[] = [];

  private constructor() {
    super();
  }

  static create(): MemorySignUpScreeningTraceChannel {
    return new MemorySignUpScreeningTraceChannel();
  }

  async record(span: RecordSpanCommandData): Promise<void> {
    this.recorded.push(span);
  }
}
