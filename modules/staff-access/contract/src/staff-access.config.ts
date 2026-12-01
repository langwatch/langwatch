import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/** Staff access's settings. */
export const staffAccessConfig = Config.define((c) => ({
  /** The deployment origin approval links are built on. */
  publicBaseUrl,
  /** Tempo's HTTP query address, such as http://tempo:3200; unset, the trace functions refuse. */
  tempoQueryEndpoint: c.env(
    "TEMPO_QUERY_ENDPOINT",
    z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.url({ protocol: /^https?$/ }).optional(),
    ),
  ),
}));

export type StaffAccessServerConfig = ConfigOf<typeof staffAccessConfig>;
