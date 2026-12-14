/**
 * Test-only doubles for a peer's suite. Application code reaches the user module only through
 * `UserApi`.
 */
export {
  type SeededSignInMethods,
  type UsersOverMemory,
  usersOverMemory,
} from "./support/users-over-memory.test-fakes.ts";
