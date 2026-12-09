/**
 * Test-only doubles for a peer's suite. Application code reaches this module only through
 * `StoredObjectApi`.
 */
export {
  traceMediaOverMemory,
  type TraceMediaOverMemory,
} from "./support/trace-media-over-memory.test-fakes.ts";
