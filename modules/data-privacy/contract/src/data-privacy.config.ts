import { Config, type ConfigOf, isSaas, nodeEnvironment } from "@langwatch/config";
import { z } from "zod";

/** Redaction config: where the PII redaction model is, and the enforcement switch. */
export const dataPrivacyConfig = Config.define((c) => ({
  /** Anything but the literal `off` enforces the native policy. */
  enforcement: c.env("LANGWATCH_DATA_PRIVACY_ENFORCEMENT", z.string().optional()),
  /** The shared leaf: production never stores a record whose strict check threw. */
  nodeEnvironment,
  /**
   * Where the PII redaction model is reached: its Lambda alias ARN (`arn:aws:lambda:...`) or its
   * HTTP address, for a cluster or self-hosted service. Unset names no model.
   */
  piiRedactionModelEndpoint: c.env("PII_REDACTION_MODEL_ENDPOINT", z.string().optional()),
  /** The shared deployment leaf: a self-hosted install runs the model and is never priced. */
  isSaas,
}));

export type DataPrivacyServerConfig = ConfigOf<typeof dataPrivacyConfig>;
