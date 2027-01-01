/**
 * Spec: modules/data-privacy/specs/message-event-text-drop.feature
 */
import type { ContentCategory } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  ANSWER,
  EVERY_CATEGORY,
  type LogRecord,
  PROMPT,
  RESULT,
  afterDrop,
  attributesOf,
  dropping,
  otlp,
} from "./data-privacy-record-ops.fixture.ts";

/** Each Spring AI content logger, the line it writes and the categories its text belongs to. */
const SPRING_AI_LOGGERS: readonly [string, string, ContentCategory | "prompt"][] = [
  [
    "chat.observation.ChatModelPromptContentObservationHandler",
    "Chat Model Prompt Content:",
    "prompt",
  ],
  ["chat.observation.ChatModelCompletionObservationHandler", "Chat Model Completion:", "output"],
  [
    "chat.client.observation.ChatClientPromptContentObservationHandler",
    "Chat Client Prompt Content:",
    "prompt",
  ],
  [
    "chat.client.observation.ChatClientCompletionObservationHandler",
    "Chat Client Completion:",
    "output",
  ],
  [
    "vectorstore.observation.VectorStoreQueryResponseObservationHandler",
    "Vector Store Query Response:",
    "input",
  ],
  [
    "image.observation.ImageModelPromptContentObservationHandler",
    "Image Model Prompt Content:",
    "input",
  ],
  [
    "audio.transcription.observation.TranscriptionModelTranscriptObservationHandler",
    "Transcription Model Transcript:",
    "output",
  ],
  [
    "audio.tts.observation.TextToSpeechModelTextContentObservationHandler",
    "Text To Speech Model Text Content:",
    "input",
  ],
];

const springLine = (identifier: string): LogRecord => ({
  body: otlp(`${identifier}\nmade-up ${identifier}`),
  attributes: [],
});

const genAiRecord = (eventName: string, key: string, text: string): LogRecord => ({
  eventName,
  attributes: attributesOf({
    [key]: JSON.stringify([{ text }]),
    "gen_ai.system": "strands-agents",
  }),
});

describe("given a project that drops every content category", () => {
  /** @scenario "A GenAI message log record loses the text in its content or message attribute" */
  it.each([
    ["gen_ai.user.message", "content", PROMPT],
    ["gen_ai.choice", "message", ANSWER],
    ["gen_ai.choice", "tool.result", RESULT],
  ])("removes the %s text held in its %s attribute", async (eventName, key, text) => {
    const [record] = await afterDrop({
      config: dropping(EVERY_CATEGORY),
      scopeName: "strands.telemetry.tracer",
      records: [genAiRecord(eventName, key, text)],
    });

    expect(JSON.stringify(record)).not.toContain(text);
    expect(record?.attributes.map(({ key: kept }) => kept)).toContain("gen_ai.system");
  });
});

describe("given a project that drops one content category", () => {
  /** @scenario "A GenAI message log record loses the text in its content or message attribute" */
  it("removes a tool result in tool.result and keeps the answer when only tool calls are dropped", async () => {
    const [record] = await afterDrop({
      config: dropping(["tools"]),
      scopeName: "strands.telemetry.tracer",
      records: [
        {
          eventName: "gen_ai.choice",
          attributes: attributesOf({ message: ANSWER, "tool.result": RESULT }),
        },
      ],
    });

    expect(record?.attributes.map(({ key }) => key)).toEqual([
      "message",
      "langwatch.privacy.dropped",
    ]);
    expect(JSON.stringify(record)).not.toContain(RESULT);
  });

  /** @scenario "Every Spring AI content logger loses its body under its category" */
  it.each(EVERY_CATEGORY)(
    "with %s dropped, only that category's lines lose their body",
    async (dropped) => {
      const stored: Record<string, string> = {};
      const expected: Record<string, string> = {};
      for (const [logger, identifier, category] of SPRING_AI_LOGGERS) {
        const [record] = await afterDrop({
          config: dropping([dropped]),
          scopeName: `org.springframework.ai.${logger}`,
          records: [springLine(identifier)],
        });
        const goes =
          category === dropped || (category === "prompt" && ["input", "system"].includes(dropped));
        const sent = JSON.stringify(springLine(identifier).body);
        stored[logger] = record?.body === undefined ? "removed" : JSON.stringify(record.body);
        expected[logger] = goes ? "removed" : sent;
      }

      expect(stored).toEqual(expected);
    },
  );
});

describe("given a project that drops no content category", () => {
  /** @scenario "Spring AI content logs are stored as sent where nothing is dropped" */
  it("leaves every Spring AI line and GenAI record exactly as it was sent", async () => {
    const sent = (): LogRecord[] => [
      ...SPRING_AI_LOGGERS.map(([, identifier]) => springLine(identifier)),
      genAiRecord("gen_ai.user.message", "content", PROMPT),
    ];
    for (const [logger] of SPRING_AI_LOGGERS) {
      const records = await afterDrop({
        config: { categories: { input: { disposition: "capture" } } },
        scopeName: `org.springframework.ai.${logger}`,
        records: sent(),
      });

      expect(records).toEqual(sent());
    }
  });
});
