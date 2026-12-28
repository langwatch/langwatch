/**
 * Why a run of the retired daily clustering failed, as its history still says (ADR-051), and what
 * the window clustering refuses.
 */

export const CLUSTERING_ERROR_CODES = {
  /**
   * No usable model configuration for the clustering LLM or embeddings —
   * the dominant production failure. Detected while resolving the
   * project's own configuration, so it is attributable with certainty.
   */
  MODEL_NOT_CONFIGURED: "model_not_configured",
  /** The model provider rejected the project's credentials, as named by
   *  langevals' `model_provider_auth_failed` failure code. */
  MODEL_PROVIDER_AUTH: "model_provider_auth",
  /** The model provider has no API key, so no call was sent: langevals'
   *  `model_provider_key_missing` failure code. */
  MODEL_PROVIDER_KEY_MISSING: "model_provider_key_missing",
  /** The instance's outbound policy refused the model endpoint, so no call was
   *  sent: langevals' `model_provider_endpoint_refused` failure code. */
  MODEL_PROVIDER_ENDPOINT_REFUSED: "model_provider_endpoint_refused",
  /** The model provider refused for rate or quota reasons, as named by
   *  langevals' `model_provider_rate_limited` failure code. */
  MODEL_PROVIDER_QUOTA: "model_provider_quota",
  /**
   * The model the project set for clustering is licensed for coding-assistant
   * surfaces only (a Codex model) and cannot run clustering. Raised by the
   * model-resolution cascade or the execution guard with a named code.
   */
  MODEL_RESTRICTED: "model_restricted",
  /**
   * The clustering service (langevals) itself failed. Ours to fix, and the
   * default for a langevals failure precisely because its response body is not
   * reliable evidence about whose fault it was.
   */
  CLUSTERING_SERVICE: "clustering_service",
  /** Anything we cannot attribute. Never user-actionable. */
  INTERNAL: "internal",
} as const;
export type ClusteringErrorCode =
  (typeof CLUSTERING_ERROR_CODES)[keyof typeof CLUSTERING_ERROR_CODES];

/** Ward linkage needs two items at least, as scipy's linkage refuses fewer. */
export class TooFewItemsToLinkError extends Error {
  readonly code = "too_few_items_to_link";
  constructor(readonly count: number) {
    super(`Ward linkage needs at least 2 items, got ${count}`);
    this.name = "TooFewItemsToLinkError";
  }
}
