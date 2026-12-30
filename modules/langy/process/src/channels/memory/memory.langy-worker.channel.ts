import {
  LangyWorker,
  type LangyTurnHolder,
  type LangyDispatchOutcome,
  type LangyWorkerCancelInput,
  type LangyWorkerDispatchInput,
  type LangyWorkerProbeInput,
  type LangyWorkerTurnState,
  type LangyWorkerTurnStateInput,
  type LangyWorkerWarmInput,
} from "../langy-worker.channel.ts";

/** The memory twin: records every call and answers with the outcome it was told to. */
export class MemoryLangyWorkerChannel extends LangyWorker implements LangyTurnHolder {
  readonly probed: LangyWorkerProbeInput[] = [];
  readonly warmed: LangyWorkerWarmInput[] = [];
  readonly dispatched: LangyWorkerDispatchInput[] = [];
  readonly cancelled: LangyWorkerCancelInput[] = [];
  readonly turnStatesAsked: LangyWorkerTurnStateInput[] = [];
  #turnState: LangyWorkerTurnState = "unknown";
  #alive = true;
  #outcome: LangyDispatchOutcome = "accepted";

  static create(): MemoryLangyWorkerChannel {
    return new MemoryLangyWorkerChannel();
  }

  setAlive({ alive }: { alive: boolean }): void {
    this.#alive = alive;
  }

  setOutcome({ outcome }: { outcome: LangyDispatchOutcome }): void {
    this.#outcome = outcome;
  }

  setTurnState({ state }: { state: LangyWorkerTurnState }): void {
    this.#turnState = state;
  }

  probe(input: LangyWorkerProbeInput): Promise<boolean> {
    this.probed.push(input);
    return Promise.resolve(this.#alive);
  }

  warm(input: LangyWorkerWarmInput): Promise<void> {
    this.warmed.push(input);
    return Promise.resolve();
  }

  dispatch(input: LangyWorkerDispatchInput): Promise<LangyDispatchOutcome> {
    this.dispatched.push(input);
    return Promise.resolve(this.#outcome);
  }

  cancel(input: LangyWorkerCancelInput): Promise<void> {
    this.cancelled.push(input);
    return Promise.resolve();
  }

  turnState(input: LangyWorkerTurnStateInput): Promise<LangyWorkerTurnState> {
    this.turnStatesAsked.push(input);
    return Promise.resolve(this.#turnState);
  }
}
