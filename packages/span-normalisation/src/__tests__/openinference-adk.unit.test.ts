import { expect, it } from "vitest";

import { LegacyOtelCanonicaliserService } from "../legacyOtelCanonicaliser.ts";
import { OpenInferenceCanonicaliserService } from "../openinferenceCanonicaliser.ts";
import { canonicaliseSpanAttributes } from "../spanCanonicalisation.ts";

/** @scenario A Google ADK invocation exposes the user message and final reply */
it("reads multipart messages without discarding the ADK invocation payloads", () => {
  // Message fields captured from an ADK InMemoryRunner reporting installed package versions.
  const input = {
    new_message: {
      parts: [{ text: "google-adk" }, { text: "openinference-instrumentation-google-adk" }],
      role: "user",
    },
    run_config: { streaming_mode: "StreamingMode.NONE", max_llm_calls: 500 },
  };
  const output = {
    content: { parts: [{ text: "2.17.1" }, { text: "1.1.13" }], role: "model" },
    author: "package_version",
  };
  const { attributes } = canonicaliseSpanAttributes({
    canonicalisers: [
      OpenInferenceCanonicaliserService.create(),
      LegacyOtelCanonicaliserService.create(),
    ],
    span: {
      name: "invocation [versions]",
      instrumentationScope: { name: "openinference.instrumentation.google_adk", version: "1.1.13" },
      kind: 0,
      parentSpanId: null,
      statusCode: 1,
      statusMessage: null,
    },
    spanAttributes: {
      "openinference.span.kind": "CHAIN",
      "input.value": JSON.stringify(input),
      "output.value": JSON.stringify(output),
    },
    events: [],
  });

  expect(attributes["gen_ai.input.messages"]).toEqual([
    { role: "user", content: "google-adk\nopeninference-instrumentation-google-adk" },
  ]);
  expect(attributes["gen_ai.output.messages"]).toEqual([
    { role: "assistant", content: "2.17.1\n1.1.13" },
  ]);
  expect(attributes["langwatch.input"]).toEqual(input);
  expect(attributes["langwatch.output"]).toEqual(output);
});
