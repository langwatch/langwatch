/**
 * Test-only doubles for a peer's suite. Application code reaches the auth module only through
 * `AuthApi`.
 */
export {
  type BrowserSessionsOverMemory,
  browserSessionsOverMemory,
} from "./support/browser-sessions-over-memory.test-fakes.ts";
