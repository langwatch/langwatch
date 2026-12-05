import type { TempoChannel } from "./tempo.channel.ts";

/** Whether this deployment names a trace store, and the channel to it when it does. */
export type TempoTarget =
  | Readonly<{ configured: true; channel: TempoChannel }>
  | Readonly<{ configured: false }>;

/** Every channel staff access holds, as the container hands them to the module class. */
export interface StaffAccessChannels {
  readonly tempo: TempoTarget;
}
