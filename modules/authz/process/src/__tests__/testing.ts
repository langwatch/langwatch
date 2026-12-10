/**
 * Test-only doubles for a peer's suite. Application code reaches the authz module only through
 * `AuthzApi`.
 */
export { type AuthzOverMemory, authzOverMemory } from "./support/authz-over-memory.test-fakes.ts";
