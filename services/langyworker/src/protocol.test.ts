import { describe, expect, it } from "vitest";

import {
  MAX_FIELD_BYTES,
  TRUNCATION_MARKER,
  boundJsonValue,
  boundText,
  parseCommand,
  truncateToBytes,
} from "./protocol.js";

describe("parseCommand", () => {
  describe("when a valid turn line", () => {
    it("parses turnId, prompt and the optional fields", () => {
      expect(
        parseCommand('{"type":"turn","turnId":"t1","prompt":"hi","system":"s","resumeToken":"r"}'),
      ).toEqual({
        type: "turn",
        turnId: "t1",
        prompt: "hi",
        system: "s",
        resumeToken: "r",
      });
    });

    it("omits optional fields that are absent", () => {
      expect(parseCommand('{"type":"turn","turnId":"t1","prompt":"hi"}')).toEqual({
        type: "turn",
        turnId: "t1",
        prompt: "hi",
      });
    });
  });

  describe("when a steer line", () => {
    /** @scenario The worker protocol carries a steer for a named turn */
    it("parses the turn id and the text", () => {
      expect(parseCommand('{"type":"steer","turnId":"t1","text":"use US instead"}')).toEqual({
        type: "steer",
        turnId: "t1",
        text: "use US instead",
      });
    });

    it("rejects a steer with no turn id or no text", () => {
      expect(parseCommand('{"type":"steer","text":"use US instead"}')).toBeUndefined();
      expect(parseCommand('{"type":"steer","turnId":"t1","text":"  "}')).toBeUndefined();
    });
  });

  describe("when a turn line carries images", () => {
    /** @scenario "A turn's images reach pi as image input" */
    it("parses each image's name, media type and base64 data", () => {
      const line = JSON.stringify({
        type: "turn",
        turnId: "t1",
        prompt: "what is this?",
        images: [
          { name: "pasted-7bd830.png", mediaType: "image/png", data: "iVBORw0KGgo=" },
          { mediaType: "image/jpeg", data: "/9j/4AAQ" },
        ],
      });
      expect(parseCommand(line)).toEqual({
        type: "turn",
        turnId: "t1",
        prompt: "what is this?",
        images: [
          { name: "pasted-7bd830.png", mediaType: "image/png", data: "iVBORw0KGgo=" },
          { mediaType: "image/jpeg", data: "/9j/4AAQ" },
        ],
      });
    });

    it("drops malformed images and keeps the turn", () => {
      const line = JSON.stringify({
        type: "turn",
        turnId: "t1",
        prompt: "hi",
        images: [
          null,
          "x",
          { mediaType: "text/plain", data: "aGk=" },
          { mediaType: "image/png", data: "" },
          { mediaType: "image/png" },
          { mediaType: "image/gif", data: "R0lGOD", name: 7 },
        ],
      });
      expect(parseCommand(line)).toEqual({
        type: "turn",
        turnId: "t1",
        prompt: "hi",
        images: [{ mediaType: "image/gif", data: "R0lGOD" }],
      });
      expect(parseCommand('{"type":"turn","turnId":"t1","prompt":"hi","images":"no"}')).toEqual({
        type: "turn",
        turnId: "t1",
        prompt: "hi",
      });
    });

    it("parses a turn line tens of MiB long", () => {
      const data = "A".repeat(27 * 1024 * 1024);
      const parsed = parseCommand(
        JSON.stringify({
          type: "turn",
          turnId: "t1",
          prompt: "hi",
          images: [{ mediaType: "image/png", data }],
        }),
      );
      expect(parsed?.type === "turn" && parsed.images?.[0]?.data.length).toBe(data.length);
    });
  });

  describe("when abort, shutdown_imminent and ping lines", () => {
    it("parses them", () => {
      expect(parseCommand('{"type":"abort","turnId":"t1"}')).toEqual({
        type: "abort",
        turnId: "t1",
      });
      expect(parseCommand('{"type":"shutdown_imminent","deadlineMs":123}')).toEqual({
        type: "shutdown_imminent",
        deadlineMs: 123,
      });
      expect(parseCommand('{"type":"ping"}')).toEqual({ type: "ping" });
    });
  });

  describe("when garbage input", () => {
    it("returns undefined for non-JSON, non-objects, unknown types and missing fields", () => {
      expect(parseCommand("not json")).toBeUndefined();
      expect(parseCommand('"a string"')).toBeUndefined();
      expect(parseCommand("[1,2]")).toBeUndefined();
      expect(parseCommand('{"type":"launch_missiles"}')).toBeUndefined();
      expect(parseCommand('{"type":"turn","prompt":"no id"}')).toBeUndefined();
      expect(parseCommand('{"type":"turn","turnId":"","prompt":"x"}')).toBeUndefined();
      expect(parseCommand('{"type":"abort"}')).toBeUndefined();
    });
  });
});

describe("boundText", () => {
  it("passes small strings through untouched", () => {
    expect(boundText({ text: "hello" })).toBe("hello");
  });

  it("caps oversized strings at the limit with the marker appended", () => {
    const bounded = boundText({ text: "x".repeat(MAX_FIELD_BYTES + 10) });
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(MAX_FIELD_BYTES);
    expect(bounded.endsWith(TRUNCATION_MARKER)).toBe(true);
  });

  it("never splits a multi-byte code point", () => {
    const bounded = boundText({ text: "é".repeat(100), maxBytes: 41 });
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(41);
    expect(bounded.endsWith(TRUNCATION_MARKER)).toBe(true);
    // Round trip must not contain a replacement char from a split code point.
    expect(bounded.includes("�")).toBe(false);
  });

  it("keeps the cap when the budget is smaller than the marker", () => {
    const bounded = boundText({ text: "é".repeat(100), maxBytes: 21 });
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(21);
    expect(bounded.includes("�")).toBe(false);
  });
});

describe("boundJsonValue", () => {
  it("passes small values through as-is", () => {
    expect(boundJsonValue({ value: { a: 1 } })).toEqual({ a: 1 });
  });

  it("replaces oversized values with a truncated marked string", () => {
    const bounded = boundJsonValue({
      value: { big: "x".repeat(MAX_FIELD_BYTES) },
      maxBytes: 1024,
    });
    expect(typeof bounded).toBe("string");
    expect((bounded as string).endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(Buffer.byteLength(bounded as string, "utf8")).toBeLessThanOrEqual(1024);
  });

  it("handles unserializable values", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(typeof boundJsonValue({ value: cyclic })).toBe("string");
  });

  // The cap applies to the fallback prose too. It was returned raw, so a cyclic
  // value was the one input that walked straight past the budget the caller
  // asked for, on a function whose whole contract is the cap.
  it("keeps the unserializable fallback inside the requested budget", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const maxBytes of [1, 8, 32]) {
      const bounded = boundJsonValue({ value: cyclic, maxBytes });
      expect(Buffer.byteLength(bounded as string, "utf8")).toBeLessThanOrEqual(maxBytes);
    }
  });
});

describe("truncateToBytes", () => {
  it("returns the string unchanged when it fits", () => {
    expect(truncateToBytes({ text: "abc", maxBytes: 10 })).toBe("abc");
  });

  it("cuts on a byte budget without splitting code points", () => {
    // "é" is 2 bytes; a 3-byte budget can only hold one whole "é".
    expect(truncateToBytes({ text: "ééé", maxBytes: 3 })).toBe("é");
    expect(truncateToBytes({ text: "abc", maxBytes: 0 })).toBe("");
  });
});
