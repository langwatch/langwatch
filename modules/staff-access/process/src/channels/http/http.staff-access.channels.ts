import type { ScopedSecrets } from "@langwatch/secrets";
import { staffAccessSecrets, type StaffAccessServerConfig } from "@langwatch/staff-access-contract";

import type { StaffAccessChannels } from "../staff-access.channels.ts";
import { HttpGrafanaChannel } from "./http.grafana.channel.ts";
import { HttpPrometheusChannel } from "./http.prometheus.channel.ts";

/** Grafana and Prometheus at the addresses the deployment names, each only when it names one. */
export class HttpStaffAccessChannels {
  static readonly requires = [] as const;

  static async create({
    config,
    secrets,
  }: {
    config: StaffAccessServerConfig;
    secrets: ScopedSecrets;
  }): Promise<StaffAccessChannels> {
    const grafana = await secrets.into(staffAccessSecrets.grafanaReadToken, (readToken) =>
      config.grafanaUrl && readToken
        ? {
            configured: true as const,
            channel: HttpGrafanaChannel.create({ origin: config.grafanaUrl, readToken }),
          }
        : { configured: false as const },
    );
    const endpoint = config.prometheusQueryEndpoint;
    return {
      grafana,
      prometheus: endpoint
        ? { configured: true, channel: HttpPrometheusChannel.create({ origin: endpoint }) }
        : { configured: false },
    };
  }
}
