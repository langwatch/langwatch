export { BLOCKED_CLOUD_DOMAINS, BLOCKED_METADATA_HOSTS } from "./ssrf/blocked-hosts.ts";
export {
  createSsrfUrlValidator,
  isBlockedCloudDomain,
  isCloudMetadataHost,
  isPrivateOrLocalhostIP,
  redactUrlForLog,
} from "./ssrf/url-validator.ts";
export {
  EGRESS_DESTINATION_REFUSED_MESSAGE,
  EgressDestinationRefusedError,
  EgressResolutionUnavailableError,
  egressRefusalReason,
  type EgressRefusalReason,
} from "./ssrf/destination-refusal.ts";
export type {
  PrivateEndpointBinding,
  SsrfAllowlistedResult,
  SsrfBoundResult,
  SsrfPolicy,
  SsrfResolvedResult,
  SsrfUnresolvedResult,
  SsrfUrlValidator,
  SsrfValidationOptions,
  SsrfValidationResult,
} from "./ssrf/url-validator.ts";
export {
  fetchValidatedDestination,
  OutboundProxyMisconfiguredError,
  OutboundProxyUnreachableError,
  RedirectRefusedError,
} from "./ssrf/fenced-fetch.ts";
export type { EgressTlsPolicy, FencedFetchOptions } from "./ssrf/fenced-fetch.ts";

/**
 * The corporate proxy self-hosted outbound calls leave through — the
 * egress fence's other half (SSRF decides which addresses, this decides
 * how). Every HTTPS caller resolves it the same way, so no bypass via a second `no_proxy` copy.
 */
export {
  globalFetchUsesEnvProxy,
  hostnameOf,
  isProxyBypassed,
  parseOutboundProxyConfig,
  resolveProxyForHost,
  type OutboundProxyConfig,
} from "./proxy/outbound-proxy.ts";
