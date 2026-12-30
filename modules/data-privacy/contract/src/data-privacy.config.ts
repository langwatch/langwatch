import {
  Config,
  type ConfigOf,
  isSaas,
  modelDataResidency,
  nodeEnvironment,
} from "@langwatch/config";
import { enablePresidio, langevalsEndpoint } from "@langwatch/evaluation-contract";
import { z } from "zod";

/**
 * Redaction pipeline config: DLP engines and enforcement switch.
 * `googleApplicationCredentials` resolves through the process's declared
 * secrets (ADR-132), never this slice — see `DataPrivacyModule.secrets`.
 */
export const dataPrivacyConfig = Config.define((c) => ({
  googleDlpDisabled: c.env(
    "LANGWATCH_DISABLE_GOOGLE_DLP",
    z.union([z.boolean(), z.string()]).optional(),
  ),
  /** Anything but the literal `off` enforces the native policy. */
  enforcement: c.env("LANGWATCH_DATA_PRIVACY_ENFORCEMENT", z.string().optional()),
  /** The shared leaf: production decides whether a missing redaction service refuses. */
  nodeEnvironment,
  /** Evaluation's leaf, held by instance: this module calls Presidio itself (R5, 2026-10-06). */
  langevalsEndpoint,
  /** Evaluation's leaf too: `false` under `@langwatch/server`, whose langevals has no Presidio. */
  enablePresidio,
  /**
   * Where the PII redaction model is reached: its Lambda alias ARN (`arn:aws:lambda:...`) or its
   * HTTP address, for a cluster or self-hosted service. Unset names no model.
   */
  piiRedactionModelEndpoint: c.env("PII_REDACTION_MODEL_ENDPOINT", z.string().optional()),
  /** The shared deployment leaf: a self-hosted install runs the model and is never priced. */
  isSaas,
  /** `eu` sends Google DLP inspections to an EU location instead of `global`. */
  modelDataResidency,
}));

export type DataPrivacyServerConfig = ConfigOf<typeof dataPrivacyConfig>;

const OFF_WORDS: ReadonlySet<string> = new Set(["0", "false", "no", "off"]);

/** What the Presidio channel is made from; no endpoint where this deployment has no Presidio. */
export function presidioChannelSettingsOf({
  config,
}: {
  config: Pick<DataPrivacyServerConfig, "enablePresidio" | "langevalsEndpoint">;
}): { endpoint: string | undefined } {
  const isOff = OFF_WORDS.has(config.enablePresidio?.trim().toLowerCase() ?? "");
  return { endpoint: isOff ? undefined : config.langevalsEndpoint };
}

/** `true` in any case turns Google DLP off, as the previous release read it. */
export function isGoogleDlpDisabled({
  config,
}: {
  config: Pick<DataPrivacyServerConfig, "googleDlpDisabled">;
}): boolean {
  const value = config.googleDlpDisabled;
  return value === true || (typeof value === "string" && value.toLowerCase() === "true");
}

/**
 * How long a redaction call may take. Not configurable: the ceiling belongs
 * to the pipeline's own budget, and no deployment has ever set it.
 */
export const DATA_PRIVACY_PRESIDIO_TIMEOUT_MS = 60_000;
