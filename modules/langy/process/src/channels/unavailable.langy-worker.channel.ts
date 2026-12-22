import {
  type LangyWorkerMetrics,
  LangyWorker,
  type LangyTurnHolder,
  type LangyDispatchOutcome,
  type LangyWorkerCancelInput,
  type LangyWorkerDispatchInput,
  type LangyWorkerProbeInput,
  type LangyWorkerTurnState,
  type LangyWorkerTurnStateInput,
  type LangyWorkerWarmInput,
} from "./langy-worker.channel.ts";

export class UnavailableLangyWorkerChannel extends LangyWorker implements LangyTurnHolder {
  private constructor(private readonly metrics: LangyWorkerMetrics) {
    super();
  }

  static create(metrics: LangyWorkerMetrics): UnavailableLangyWorkerChannel {
    return new UnavailableLangyWorkerChannel(metrics);
  }

  probe(_input: LangyWorkerProbeInput): Promise<boolean> {
    return Promise.resolve(false);
  }

  warm(_input: LangyWorkerWarmInput): Promise<void> {
    return Promise.resolve();
  }

  dispatch(_input: LangyWorkerDispatchInput): Promise<LangyDispatchOutcome> {
    this.metrics.recordDispatch({ outcome: "error" });
    return Promise.resolve("unavailable");
  }

  cancel(_input: LangyWorkerCancelInput): Promise<void> {
    return Promise.resolve();
  }

  turnState(_input: LangyWorkerTurnStateInput): Promise<LangyWorkerTurnState> {
    return Promise.resolve("unknown");
  }
}
