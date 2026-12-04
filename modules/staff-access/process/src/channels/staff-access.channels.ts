import type { GrafanaChannel } from "./grafana.channel.ts";
import type { PrometheusChannel } from "./prometheus.channel.ts";

/** Whether this deployment names a store, and the channel to it when it does. */
export type StoreTarget<Channel> =
  | Readonly<{ configured: true; channel: Channel }>
  | Readonly<{ configured: false }>;

/** Every channel staff access holds, as the container hands them to the module class. */
export interface StaffAccessChannels {
  readonly grafana: StoreTarget<GrafanaChannel>;
  readonly prometheus: StoreTarget<PrometheusChannel>;
}
