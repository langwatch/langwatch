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
  OriginCheck,
  type OriginCheckMode,
  type OriginJudgement,
  type OriginVerdict,
} from "./origin-check.ts";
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
