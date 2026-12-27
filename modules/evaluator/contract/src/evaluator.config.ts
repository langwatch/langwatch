import { Config, type ConfigOf, isSaas, publicBaseUrl } from "@langwatch/config";

/**
 * Evaluator's settings: the shared deployment origin its platform URLs are built on, and whether
 * this is the hosted product (the engine move picks its decision model by it).
 */
export const evaluatorConfig = Config.define(() => ({ publicBaseUrl, isSaas }));

export type EvaluatorServerConfig = ConfigOf<typeof evaluatorConfig>;
