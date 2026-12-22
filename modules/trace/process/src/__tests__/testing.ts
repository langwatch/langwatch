/**
 * Test-only doubles, and the read redaction, for a peer's suite. Application code reaches trace
 * only through `TraceApi`.
 */
export { applyTraceProtections } from "../features/read/rules/trace-read-redaction.rules.ts";
export {
  traceRemovalReadsOverMemory,
  type TraceRemovalReadsOverMemory,
} from "./support/trace-removal-reads-over-memory.test-fakes.ts";
