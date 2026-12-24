/**
 * Why the address policy refused a destination: for the structured log and metrics only. A caller
 * never turns it into customer copy, so a refusal cannot tell anyone whether a name resolved or
 * where to (specs/security/ssrf-blocking.feature, "Every refusal reads the same to the caller").
 */
export type EgressRefusalReason =
  | "metadata_endpoint"
  | "cloud_internal_domain"
  | "on_premise_domain"
  | "private_address"
  | "unresolvable_host"
  | "invalid_url";

/** The one message every address refusal carries, whatever its reason. */
export const EGRESS_DESTINATION_REFUSED_MESSAGE =
  "This destination is not allowed by the outbound address policy";

/**
 * The destination was refused by the address policy before any request was sent. Only an
 * `invalid_url` refusal keeps its own message: it describes what the caller wrote, not the network.
 */
export class EgressDestinationRefusedError extends Error {
  readonly reason: EgressRefusalReason;

  constructor(reason: Exclude<EgressRefusalReason, "invalid_url">);
  constructor(reason: "invalid_url", message: string);
  constructor(reason: EgressRefusalReason, message?: string) {
    super(reason === "invalid_url" && message ? message : EGRESS_DESTINATION_REFUSED_MESSAGE);
    this.reason = reason;
    this.name = "EgressDestinationRefusedError";
  }
}

/**
 * The resolver failed to answer for a name (a timeout, a server failure) rather than saying it
 * does not exist. Not a policy refusal: the same call may succeed later, so callers retry it.
 */
export class EgressResolutionUnavailableError extends Error {
  readonly code = "EAI_AGAIN";

  constructor(hostname: string) {
    super(`Could not resolve hostname right now: ${hostname}`);
    this.name = "EgressResolutionUnavailableError";
  }
}

/** The refusal reason when the error is a policy refusal, else undefined. For logs, never copy. */
export function egressRefusalReason(error: unknown): EgressRefusalReason | undefined {
  return error instanceof EgressDestinationRefusedError ? error.reason : undefined;
}
