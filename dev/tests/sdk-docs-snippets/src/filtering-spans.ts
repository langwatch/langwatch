// Snippets from docs/integration/typescript/tutorials/filtering-spans.mdx
import { LangWatchTraceExporter, type TraceFilter } from "langwatch/observability";

import { check } from "./harness.ts";

const filters: TraceFilter[] = [{ preset: "vercelAIOnly" }];
const exporters = [
  new LangWatchTraceExporter({ apiKey: "sk-lw-example" }),
  new LangWatchTraceExporter({ apiKey: "sk-lw-example", filters: [] }),
  new LangWatchTraceExporter({ apiKey: "sk-lw-example", filters }),
  new LangWatchTraceExporter({
    apiKey: "sk-lw-example",
    filters: [{ preset: "excludeHttpRequests" }],
  }),
];
check(
  "LangWatchTraceExporter loads from langwatch/observability",
  exporters.every((e) => e instanceof LangWatchTraceExporter),
);
await Promise.all(exporters.map((e) => e.shutdown()));
