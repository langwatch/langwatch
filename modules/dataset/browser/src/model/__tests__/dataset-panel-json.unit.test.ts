import { describe, expect, it } from "vitest";

import { formatPanelValue } from "../dataset-panel-json.ts";

describe("formatPanelValue()", () => {
  it("indents JSON text", () => {
    expect(formatPanelValue('{"a":1}')).toEqual({ formatted: '{\n  "a": 1\n}', isJson: true });
  });

  it("keeps the stored text when an integer is beyond 2^53", () => {
    const stored = '{"id":1234567890123456789}';
    expect(formatPanelValue(stored).formatted).toBe(stored);
  });

  it("leaves plain text alone", () => {
    expect(formatPanelValue("hello")).toEqual({ formatted: "hello", isJson: false });
  });

  it("keeps whitespace inside strings when comparing", () => {
    expect(formatPanelValue('{"a": "x  y"}').formatted).toBe('{\n  "a": "x  y"\n}');
  });
});
