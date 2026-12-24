import { describe, expect, it } from "vitest";

import { acceptsEventStream } from "../evaluation-accept.rules.ts";

describe("acceptsEventStream", () => {
  it.each([
    ["text/event-stream", true],
    ["application/json, text/event-stream", true],
    ["Text/Event-Stream; q=0.5", true],
    ["application/json, text/event-stream;q=0", false],
    ["text/event-stream;q=0.0", false],
    ["application/json", false],
    ["*/*", false],
    [null, false],
  ])("for Accept %s answers %s", (accept, expected) => {
    expect(acceptsEventStream({ accept })).toBe(expected);
  });
});
