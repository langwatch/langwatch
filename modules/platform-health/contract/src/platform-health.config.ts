import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

/** The model the canaries run on when the deployment names none; it is in the model catalogue. */
export const PLATFORM_HEALTH_DEFAULT_PROBE_MODEL = "openai/gpt-6-luna";

/**
 * The provider/model shape Langy accepts for a model override: the same as
 * `langyModelOverrideSchema` in @langwatch/langy-contract (langy-trpc.schemas.ts), copied because
 * this contract does not depend on Langy's. Keep the two in step.
 */
const PROVIDER_MODEL = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9._:-]+)+$/;
const PROVIDER_MODEL_MAX_LENGTH = 200;

/** The probe model setting's parser, exported so a parity test can hold it against Langy's. */
export const platformHealthProbeModelSchema = z
  .string()
  .optional()
  .transform((value) => value?.trim() || PLATFORM_HEALTH_DEFAULT_PROBE_MODEL)
  .pipe(
    z
      .string()
      .regex(PROVIDER_MODEL, "must be provider/model, for example openai/gpt-6-luna")
      .max(PROVIDER_MODEL_MAX_LENGTH),
  );

/** Platform health's settings: the origin its report links use, and the canaries' model. */
export const platformHealthConfig = Config.define((c) => ({
  publicBaseUrl,
  /**
   * The one model the Langy canary and the scenario canary's simulator and judge run on, so a
   * retired stored model cannot fail them; a prompt target keeps its own. A value that is not
   * provider/model refuses the start, since every probe would fail on it as an outage.
   */
  probeModel: c.env("PLATFORM_HEALTH_PROBE_MODEL", platformHealthProbeModelSchema),
}));

export type PlatformHealthServerConfig = ConfigOf<typeof platformHealthConfig>;
