// The base policy classes a process composes its responses from. Named values,
// never inline data: a deployment chains onto a default, it never assembles one.

export { BrowserOriginGuard, type OriginBearingRequest } from "./browser-origin.ts";
export {
  ClientAddress,
  trustedHopRange,
  type AddressedRequest,
  type TrustedHopRange,
} from "./client-address.ts";
export {
  ContentSecurityPolicy,
  storageConnectSources,
  type StorageEndpoints,
} from "./content-security-policy.ts";
export {
  SecurityHeaders,
  servesPlainHttp,
  type TransportSecurityOptions,
} from "./security-headers.ts";
export {
  restSurfaceDefaults,
  trpcSurfaceDefaults,
  browserBundleDefaults,
  type SurfaceDefaultsOptions,
} from "./defaults.ts";
export {
  InternalNetworkGate,
  InternalRouteOutsideNetworkError,
  INTERNAL_ROUTE_PREFIX,
  PROXY_HEADERS,
  isInternalPath,
  isPrivateAddress,
  refusalReasonOf,
  type InternalNetworkRefusalReason,
} from "./internal-network.ts";
export {
  CONNECT_ROUTE_PREFIX,
  RequestTargetScope,
  type RequestTargetRefusal,
  type ScopedRequest,
} from "./request-target-scope.ts";
