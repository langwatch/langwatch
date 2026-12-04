/**
 * Test-only entry for a peer's suite. Application code reaches entitlement only through
 * `EntitlementApi`; a peer's test resolves a plan through the real service here.
 */
export { entitlementOverBaseline } from "./support/entitlement-over-baseline.test-fakes.ts";
