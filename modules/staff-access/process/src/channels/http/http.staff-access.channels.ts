import type { StaffAccessServerConfig } from "@langwatch/staff-access-contract";

import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { HttpTempoChannel } from "./http.tempo.channel.ts";

/** Tempo's query API at the address the deployment names, if it names one. */
export class HttpStaffAccessChannels {
  static readonly requires = [] as const;

  static create({ config }: { config: StaffAccessServerConfig }): StaffAccessChannels {
    const endpoint = config.tempoQueryEndpoint;
    return {
      tempo: endpoint
        ? { configured: true, channel: HttpTempoChannel.create({ endpoint }) }
        : { configured: false },
    };
  }
}
