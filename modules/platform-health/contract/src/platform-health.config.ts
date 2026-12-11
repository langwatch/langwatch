import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/** The model the canaries run on when the deployment names none; it is in the model catalogue. */
export const PLATFORM_HEALTH_DEFAULT_PROBE_MODEL = "openai/gpt-6-luna";

/** Platform health's settings: the origin its report links use, and the canaries' model. */
export const platformHealthConfig = Config.define((c) => ({
  publicBaseUrl,
  /** The Langy and scenario canaries' one model: a retired stored model cannot fail them. */
  probeModel: c.env(
    "PLATFORM_HEALTH_PROBE_MODEL",
    z
      .string()
      .optional()
      .transform((value) => value?.trim() || PLATFORM_HEALTH_DEFAULT_PROBE_MODEL),
  ),
}));

export type PlatformHealthServerConfig = ConfigOf<typeof platformHealthConfig>;
