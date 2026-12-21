/**
 * What Turn on does with a ticked template that reads a span: fill it with the one span name the
 * project sent, or open the editor to pick one.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { describe, expect, it } from "vitest";

import { templateSpanPickOf } from "../monitor-template.ts";

describe("templateSpanPickOf", () => {
  /** @scenario "A ticked template that needs a span fills it only when one span name fits" */
  it("fills the one name seen, and opens the editor for none or several", () => {
    expect(templateSpanPickOf([{ name: "book_appointment" }])).toEqual({
      kind: "fill",
      span: "book_appointment",
    });
    expect(templateSpanPickOf([])).toEqual({ kind: "open_editor" });
    expect(templateSpanPickOf([{ name: "book_appointment" }, { name: "cancel" }])).toEqual({
      kind: "open_editor",
    });
  });
});
