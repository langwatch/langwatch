import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/** No path, query, fragment or credentials, which would change what is asked. */
const isOrigin = (value: string): boolean => /^https?:\/\/[^/?#@\\]+\/?$/i.test(value);

/** An optional origin: blank reads as unset, anything past the port is refused. */
const optionalOrigin = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .url({ protocol: /^https?$/ })
    .refine(isOrigin, "is a scheme, a host and a port, and nothing after them")
    .optional(),
);

/** Staff access's settings. */
export const staffAccessConfig = Config.define((c) => ({
  /** The deployment origin approval links are built on. */
  publicBaseUrl,
  /** Prometheus's HTTP query address; unset, platform.metric_rate refuses. */
  prometheusQueryEndpoint: c.env("PROMETHEUS_QUERY_ENDPOINT", optionalOrigin),
  /** Tempo's HTTP query address, such as http://tempo:3200; unset, the trace functions refuse. */
  tempoQueryEndpoint: c.env("TEMPO_QUERY_ENDPOINT", optionalOrigin),
}));

export type StaffAccessServerConfig = ConfigOf<typeof staffAccessConfig>;
