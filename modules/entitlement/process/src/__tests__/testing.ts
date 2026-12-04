/**
 * Test-only entry for a peer's suite. Application code reaches entitlement only through
 * `EntitlementApi`; a peer's test resolves a plan through the real service here.
 */
export { EntitlementService } from "../services/entitlement.service.ts";
