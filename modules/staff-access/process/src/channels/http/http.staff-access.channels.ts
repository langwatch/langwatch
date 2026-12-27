import type { StaffAccessServerConfig } from "@langwatch/staff-access-contract";

import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { HttpLogReaderChannel } from "./http.log-reader.channel.ts";
import { HttpPrometheusChannel } from "./http.prometheus.channel.ts";
import { HttpTempoChannel } from "./http.tempo.channel.ts";

/** The observability stores at the addresses the deployment names, each only when it names one. */
export class HttpStaffAccessChannels {
  static readonly requires = [] as const;

  static create({ config }: { config: StaffAccessServerConfig }): StaffAccessChannels {
    const prometheus = config.prometheusQueryEndpoint;
    const tempo = config.tempoQueryEndpoint;
    const { logReaderEndpoint: endpoint, logReaderTokenFile: tokenFile } = config;
    return {
      prometheus: prometheus
        ? { configured: true, channel: HttpPrometheusChannel.create({ origin: prometheus }) }
        : { configured: false },
      tempo: tempo
        ? { configured: true, channel: HttpTempoChannel.create({ endpoint: tempo }) }
        : { configured: false },
      logs:
        endpoint && tokenFile
          ? { configured: true, channel: HttpLogReaderChannel.create({ endpoint, tokenFile }) }
          : { configured: false },
    };
  }
}
