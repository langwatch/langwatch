/**
 * Test-only doubles for a peer's suite. Application code reaches the organization module only
 * through `OrganizationApi`.
 */
export {
  type OrganizationsOverMemory,
  organizationsOverMemory,
} from "./support/organizations-over-memory.test-fakes.ts";
