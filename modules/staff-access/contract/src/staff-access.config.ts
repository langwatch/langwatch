import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/** No path, query, fragment or credentials, which would change what is asked. */
const isOrigin = (value: string): boolean => /^https?:\/\/[^/?#@\\]+\/?$/i.test(value);

/** Staff access's settings. */
export const staffAccessConfig = Config.define((c) => ({
  /** The deployment origin approval links are built on. */
  publicBaseUrl,
  /** Tempo's HTTP query address, such as http://tempo:3200; unset, the trace functions refuse. */
  tempoQueryEndpoint: c.env(
    "TEMPO_QUERY_ENDPOINT",
    z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z
        .url({ protocol: /^https?$/ })
        .refine(isOrigin, "is a scheme, a host and a port, and nothing after them")
        .optional(),
    ),
  ),
}));

export type StaffAccessServerConfig = ConfigOf<typeof staffAccessConfig>;
