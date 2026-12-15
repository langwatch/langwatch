import type { EventingCommandSender } from "@langwatch/eventing";
import { TraceCapabilityUnavailableError } from "@langwatch/trace-contract";

import type {
  CompleteTraceErasureCommandData,
  FinishErasureMarkingCommandData,
  MarkErasureTracesCommandData,
  RecordErasingStartedCommandData,
  RecordErasureFailedCommandData,
  RecordMarkingFailedCommandData,
  RecordTracesArchivedCommandData,
  RecordTracesErasedCommandData,
  RecordTracesRestoredCommandData,
  RequestTraceErasureCommandData,
  RetryTraceErasureCommandData,
} from "../eventing/trace-removal.events.ts";

type Sender<Data> = Pick<EventingCommandSender<Data>, "send">;

type TraceRemovalSenders = Readonly<{
  recordTracesArchived: Sender<RecordTracesArchivedCommandData>;
  recordTracesRestored: Sender<RecordTracesRestoredCommandData>;
}>;

type TraceErasureSenders = Readonly<{
  requestErasure: Sender<RequestTraceErasureCommandData>;
  markTraces: Sender<MarkErasureTracesCommandData>;
  recordErasingStarted: Sender<RecordErasingStartedCommandData>;
  recordTracesErased: Sender<RecordTracesErasedCommandData>;
  completeErasure: Sender<CompleteTraceErasureCommandData>;
  recordErasureFailed: Sender<RecordErasureFailedCommandData>;
  retryErasure: Sender<RetryTraceErasureCommandData>;
  finishMarking: Sender<FinishErasureMarkingCommandData>;
  recordMarkingFailed: Sender<RecordMarkingFailedCommandData>;
}>;

/** The trace_removal and trace_erasure senders; unbound, each refuses by name. */
export class TraceRemovalCommandsService {
  #removal: TraceRemovalSenders | undefined;
  #erasure: TraceErasureSenders | undefined;

  private constructor(private readonly role: string) {}

  static create({ role }: { role: string }): TraceRemovalCommandsService {
    return new TraceRemovalCommandsService(role);
  }

  connectRemoval(senders: TraceRemovalSenders): void {
    this.#removal = senders;
  }

  connectErasure(senders: TraceErasureSenders): void {
    this.#erasure = senders;
  }

  get removal(): TraceRemovalSenders {
    if (!this.#removal) {
      throw new TraceCapabilityUnavailableError(this.role, "the trace_removal commands");
    }
    return this.#removal;
  }

  get erasure(): TraceErasureSenders {
    if (!this.#erasure) {
      throw new TraceCapabilityUnavailableError(this.role, "the trace_erasure commands");
    }
    return this.#erasure;
  }
}
