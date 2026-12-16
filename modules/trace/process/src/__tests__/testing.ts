/**
 * Test-only doubles for a peer's suite. Application code reaches trace only through `TraceApi`.
 */
export {
  traceRemovalReadsOverMemory,
  type TraceRemovalReadsOverMemory,
} from "./support/trace-removal-reads-over-memory.test-fakes.ts";
