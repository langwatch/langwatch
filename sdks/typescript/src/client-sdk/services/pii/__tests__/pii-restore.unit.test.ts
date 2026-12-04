import { describe, expect, it } from "vitest";

import { restore, restoreJsonText, restoreText, StreamRestorer } from "../restore";

const MAPPING = {
  "[NAME_1]": "Alice Smith",
  "[EMAIL_1]": "alice@acme.com",
  "[NAME_2]": 'Bob "B" Jones',
};

describe("restore", () => {
  it("restores known placeholders and leaves unknown ones", () => {
    expect(restoreText("Hi [NAME_1], mail [EMAIL_1] or [PHONE_9]", MAPPING)).toBe(
      "Hi Alice Smith, mail alice@acme.com or [PHONE_9]",
    );
  });

  it("leaves brackets that are not placeholders", () => {
    expect(restoreText("list[0] and [name_1] and [NAME]", MAPPING)).toBe(
      "list[0] and [name_1] and [NAME]",
    );
  });

  it("escapes values in JSON so it stays valid", () => {
    const restored = restoreJsonText('{"to": "[NAME_2]", "cc": "[EMAIL_1]"}', MAPPING);
    expect(JSON.parse(restored)).toEqual({ to: 'Bob "B" Jones', cc: "alice@acme.com" });
  });

  it("walks objects, arrays and JSON strings without touching the input", () => {
    const value = {
      message: "Dear [NAME_1]",
      recipients: ["[EMAIL_1]"],
      arguments: '{"name": "[NAME_2]"}',
      count: 3,
      flag: null,
    };
    expect(restore(value, MAPPING)).toEqual({
      message: "Dear Alice Smith",
      recipients: ["alice@acme.com"],
      arguments: '{"name": "Bob \\"B\\" Jones"}',
      count: 3,
      flag: null,
    });
    expect(value.message).toBe("Dear [NAME_1]");
  });
});

describe("escaped placeholders", () => {
  it("come back as typed, never as a mapped value", () => {
    expect(restoreText("I typed [NAME_1_LITERAL], I am [NAME_1]", MAPPING)).toBe(
      "I typed [NAME_1], I am Alice Smith",
    );
    expect(restoreText("[NAME_1_LITERAL_LITERAL]", MAPPING)).toBe("[NAME_1_LITERAL]");
    expect(JSON.parse(restoreJsonText('{"to": "[EMAIL_1_LITERAL]"}', MAPPING))).toEqual({
      to: "[EMAIL_1]",
    });
  });

  it("never reads a placeholder from the object prototype", () => {
    expect(restoreText("[CONSTRUCTOR_1]", {})).toBe("[CONSTRUCTOR_1]");
  });
});

describe("StreamRestorer", () => {
  it("never splits a placeholder across chunks", () => {
    const restorer = new StreamRestorer(MAPPING);
    const emitted = ["Hello [NA", "ME_", "1], your mail is [", "EMAIL_1]", "."].map((chunk) =>
      restorer.push(chunk),
    );
    emitted.push(restorer.flush());
    expect(emitted[0]).toBe("Hello ");
    expect(emitted.join("")).toBe("Hello Alice Smith, your mail is alice@acme.com.");
    for (const piece of emitted) {
      expect(piece).not.toMatch(/\[NA|\[EMAIL/);
    }
  });

  it("releases brackets that cannot be placeholders", () => {
    const restorer = new StreamRestorer(MAPPING);
    expect(restorer.push("items[")).toBe("items");
    expect(restorer.push("0] done")).toBe("[0] done");
  });

  it("flushes an unfinished tail", () => {
    const restorer = new StreamRestorer(MAPPING);
    expect(restorer.push("ends with [NAME")).toBe("ends with ");
    expect(restorer.flush()).toBe("[NAME");
  });

  it("escapes values in JSON mode", () => {
    const restorer = new StreamRestorer(MAPPING, { json: true });
    const text = restorer.push('{"to": "[NAM') + restorer.push('E_2]"}') + restorer.flush();
    expect(JSON.parse(text)).toEqual({ to: 'Bob "B" Jones' });
  });
});
