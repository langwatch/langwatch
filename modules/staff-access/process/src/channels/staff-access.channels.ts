import type { LogReaderChannel } from "./log-reader.channel.ts";
import type { PrometheusChannel } from "./prometheus.channel.ts";
import type { TempoChannel } from "./tempo.channel.ts";

/** Whether this deployment names a store, and the channel to it when it does. */
export type StoreTarget<Channel> =
  | Readonly<{ configured: true; channel: Channel }>
  | Readonly<{ configured: false }>;

/** Whether this deployment names a trace store, and the channel to it when it does. */
export type TempoTarget = StoreTarget<TempoChannel>;

/** Every channel staff access holds, as the container hands them to the module class. */
export interface StaffAccessChannels {
  readonly prometheus: StoreTarget<PrometheusChannel>;
  readonly tempo: TempoTarget;
  readonly logs: StoreTarget<LogReaderChannel>;
}
