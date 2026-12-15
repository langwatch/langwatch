// Snippets from docs/integration/typescript/tutorials/capturing-input-output.mdx
import { getLangWatchTracer } from "langwatch";

import { captureSpans, check, ioOf, shown } from "./harness.ts";

const spans = captureSpans({ dataCapture: "all" });
const tracer = getLangWatchTracer("input-output-example");

// No arguments: the return value is the output
await tracer.withActiveSpan("Greeting", async () => "Hello, Alice!");
await spans.flush();
console.log(`Greeting attributes: ${JSON.stringify(spans.span("Greeting")?.attributes)}`);
check(
  "Greeting output is the return value",
  ioOf(spans.span("Greeting")?.attributes).output ===
    JSON.stringify({ type: "text", value: "Hello, Alice!" }),
);

// Automatic capture: arguments passed after the callback are the input, the return value the output
await tracer.withActiveSpan(
  "GreetUser",
  async (span, user: { name: string }) => {
    span.setAttributes({ operation: "greeting" });
    return `Hello, ${user.name}!`;
  },
  { name: "Alice" },
);

// Per-span override: nothing is captured for this span
await tracer.withActiveSpan("SensitiveOperation", { dataCapture: "none" }, async () => {
  return { status: "processed" };
});

// Per-span "output": the return value is recorded, the argument is not
await tracer.withActiveSpan(
  "CheckPin",
  { dataCapture: "output" },
  async (span, pin: string) => ({ valid: pin.length === 4 }),
  "1234",
);

// An explicit setOutput() wins over the return value
await tracer.withActiveSpan("UserIntentProcessing", async (span) => {
  span.setOutput("json", { intent: "book_flight" });
  return { status: "success", intent: "book_flight" };
});

// A thrown error records the error and no output
await tracer
  .withActiveSpan("RiskyOperation", async () => {
    throw new Error("processing failed");
  })
  .catch(() => undefined);

// A value that cannot be serialised never breaks the caller
const circular: Record<string, unknown> = { id: "loop" };
circular.self = circular;
const returned = await tracer.withActiveSpan("CircularResult", async () => circular);
await spans.flush();

const greet = ioOf(spans.span("GreetUser")?.attributes);
console.log(`GreetUser attributes: input=${shown(greet.input)} output=${shown(greet.output)}`);
check(
  "GreetUser input is the argument",
  greet.input === JSON.stringify({ type: "json", value: { name: "Alice" } }),
);
check(
  "GreetUser output is the return value",
  greet.output === JSON.stringify({ type: "text", value: "Hello, Alice!" }),
);

const sensitive = ioOf(spans.span("SensitiveOperation")?.attributes);
check(
  'dataCapture: "none" on the span captures nothing',
  spans.span("SensitiveOperation") !== undefined &&
    sensitive.input === undefined &&
    sensitive.output === undefined,
);

const pin = ioOf(spans.span("CheckPin")?.attributes);
check(
  'dataCapture: "output" on the span records the output only',
  pin.input === undefined &&
    pin.output === JSON.stringify({ type: "json", value: { valid: true } }),
);

const intent = ioOf(spans.span("UserIntentProcessing")?.attributes);
check(
  "explicit setOutput() is kept",
  intent.output === JSON.stringify({ type: "json", value: { intent: "book_flight" } }),
  `output=${shown(intent.output)}`,
);

const risky = spans.span("RiskyOperation");
check(
  "thrown error: status ERROR, no output",
  risky?.status.code === 2 && ioOf(risky.attributes).output === undefined,
);

check(
  "circular return value: caller gets it back, span still exported",
  returned === circular && spans.span("CircularResult") !== undefined,
  `output=${shown(ioOf(spans.span("CircularResult")?.attributes).output)}`,
);

await spans.shutdown();
