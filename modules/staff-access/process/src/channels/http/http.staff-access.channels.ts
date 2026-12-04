import type { StaffAccessServerConfig } from "@langwatch/staff-access-contract";

import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { HttpPrometheusChannel } from "./http.prometheus.channel.ts";

/** Prometheus at the address the deployment names, only when it names one. */
export class HttpStaffAccessChannels {
  static readonly requires = [] as const;

  static create({ config }: { config: StaffAccessServerConfig }): StaffAccessChannels {
    const endpoint = config.prometheusQueryEndpoint;
    return {
      prometheus: endpoint
        ? { configured: true, channel: HttpPrometheusChannel.create({ origin: endpoint }) }
        : { configured: false },
    };
  }
}
