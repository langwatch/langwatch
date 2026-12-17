// Snippets from docs/integration/typescript/tutorials/manual-instrumentation.mdx
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import {
  FilterableBatchSpanProcessor,
  getLangWatchTracer,
  type SpanProcessingExcludeRule,
} from "langwatch";

import { captureSpans, check } from "./harness.ts";

// The page sends to LangWatchExporter; an in-memory one stands in so nothing leaves the machine
const filteredExporter = new InMemorySpanExporter();
const processor = new FilterableBatchSpanProcessor(filteredExporter, [
  { fieldName: "span_name", matchValue: "/health", matchOperation: "includes" },
  {
    fieldName: "instrumentation_scope_name",
    matchValue: "health-checks",
    matchOperation: "exact_match",
  },
]);

// The rule shape the page used before: not a valid rule, so it filters nothing
const oldRuleExporter = new InMemorySpanExporter();
const oldRules = [
  { attribute: "http.url", value: "/health" },
] as unknown as SpanProcessingExcludeRule[];
const oldRuleProcessor = new FilterableBatchSpanProcessor(oldRuleExporter, oldRules);

const spans = captureSpans({ extraProcessors: [processor, oldRuleProcessor] });
const tracer = getLangWatchTracer("my-service");

async function processRequest(input: string): Promise<string> {
  return `processed: ${input}`;
}

await tracer.withActiveSpan("my-operation", async (span) => {
  span.setType("llm");
  span.setInput("Hello, world!");
  const result = await processRequest("Hello, world!");
  span.setOutput(result);
  span.setStatus({ code: SpanStatusCode.OK });
  return result;
});

await tracer.withActiveSpan("GET /health", async () => "ok");
await tracer.withActiveSpan("GET /api/users", async () => "ok");
await processor.forceFlush();
await spans.flush();
await oldRuleProcessor.forceFlush();

const exported = filteredExporter.getFinishedSpans().map((s) => s.name);
console.log(`Filtered exporter received: ${JSON.stringify(exported)}`);
const oldExported = oldRuleExporter.getFinishedSpans().map((s) => s.name);
console.log(`Old docs rule exporter received: ${JSON.stringify(oldExported)}`);
check(
  "my-operation ran with SpanStatusCode.OK",
  spans.span("my-operation")?.status.code === SpanStatusCode.OK,
);
check("the /health span is dropped", !exported.includes("GET /health"));
check("other spans are still exported", exported.includes("GET /api/users"));

await spans.shutdown();
