/**
 * Language detection in nlpgo (ADR-279), as this module reaches it: the langevals post and answer,
 * at nlpgo's address.
 */
import type { LangevalsChannel } from "./langevals.channel.ts";

const EVALUATORS_PATH = "/go/evaluators";

/** The base the evaluator type and `/evaluate` follow. */
export function languageDetectionEndpointOf({ nlpServiceUrl }: { nlpServiceUrl: string }): string {
  return `${nlpServiceUrl.replace(/\/$/, "")}${EVALUATORS_PATH}`;
}

/** The header nlpgo names its version in, on every answer. */
export const NLPGO_VERSION_HEADER = "X-LangWatch-NLPGO-Version";

/** nlpgo cannot answer language detection: it is older than the route, or none is configured. */
export class LanguageDetectionRouteMissingError extends Error {
  readonly nlpgoVersion: string | null;

  constructor({ nlpgoVersion }: { nlpgoVersion: string | null }) {
    super("nlpgo has no language detection route");
    this.name = "LanguageDetectionRouteMissingError";
    this.nlpgoVersion = nlpgoVersion;
  }
}

/** Throws `LanguageDetectionRouteMissingError` where nlpgo cannot answer, before any retry. */
export type LanguageDetectionChannel = LangevalsChannel;
