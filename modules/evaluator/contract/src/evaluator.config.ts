import { Config, type ConfigOf, isSaas, publicBaseUrl } from "@langwatch/config";

/**
 * Evaluator's settings: the shared deployment origin its platform URLs are built on, and whether
 * this is the hosted product (the engine move waits for the editor flag there only).
 */
export const evaluatorConfig = Config.define(() => ({ publicBaseUrl, isSaas }));

export type EvaluatorServerConfig = ConfigOf<typeof evaluatorConfig>;
