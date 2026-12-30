import {
  Config,
  type ConfigOf,
  sessionBaseUrl,
  telemetryExporterEndpoint,
} from "@langwatch/config";
import { defineBrowserConfig } from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { Secret } from "@langwatch/secrets/secret";
import { telemetryExporterHeaders } from "@langwatch/secrets/shared-secrets";
import { z } from "zod";

const blankIsUnset = (value: unknown) => (value === "" ? undefined : value);

/** A written switch reads as the previous release read it: only `1` or `true`, any case, is on. */
const ON_SPELLING = /^(1|true)$/i;

/**
 * Browser tracing (ADR-058) is off unless switched on, as the previous release had it. It exports
 * to rum's collector, else the deprecated `OTEL_EXPORTER_OTLP_*` (warned at boot); with neither
 * the door refuses.
 */
export const rumConfig = Config.define((c) => ({
  enabled: c.env(
    "RUM_ENABLED",
    z
      .string()
      .optional()
      .transform((value) => value !== undefined && ON_SPELLING.test(value)),
  ),
  sampleRatio: c.env(
    "RUM_SAMPLE_RATIO",
    z.preprocess(blankIsUnset, z.coerce.number().min(0).max(1).default(1).catch(1)),
  ),
  collectorEndpoint: c.env(
    "RUM_COLLECTOR_ENDPOINT",
    z.preprocess(blankIsUnset, z.string().min(1).optional()),
  ),
  telemetryEndpoint: telemetryExporterEndpoint,
  /** The pages browser telemetry is accepted from, the setting auth's origin rule reads. */
  appBaseUrl: sessionBaseUrl,
}));

export type RumConfig = ConfigOf<typeof rumConfig>;

/** The collector's auth headers, `key=value,key2=value2`: a credential, never a config field. */
export const rumSecrets = {
  collectorHeaders: Secret.load("RUM_COLLECTOR_HEADERS", { optional: true }),
  /** The shared exporter headers, read only as the deprecated fallback. */
  telemetryHeaders: telemetryExporterHeaders,
} as const;

/** All a browser learns: whether to trace, and what share of sessions to record. */
const rumWebConfigSchemaDefinition = z.strictObject({
  enabled: z.boolean(),
  sampleRatio: z.number().min(0).max(1),
});
export interface RumWebConfigSchema extends Named<typeof rumWebConfigSchemaDefinition> {}
export const rumWebConfigSchema: RumWebConfigSchema = rumWebConfigSchemaDefinition;

export type RumWebConfig = z.infer<typeof rumWebConfigSchema>;

/** The door accepts only pages of this origin, so a base URL that is not http(s) accepts none. */
function namesAWebOrigin(url: string | undefined): boolean {
  if (url === undefined || !URL.canParse(url)) return false;
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:";
}

/** On only when switched on, a collector would receive it and the door knows the app's pages. */
export const rumBrowserConfig = defineBrowserConfig({
  schema: rumWebConfigSchema,
  project: (config: RumConfig) => ({
    enabled:
      config.enabled &&
      Boolean(config.collectorEndpoint ?? config.telemetryEndpoint) &&
      namesAWebOrigin(config.appBaseUrl),
    sampleRatio: config.sampleRatio,
  }),
});
