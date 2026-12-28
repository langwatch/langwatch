/**
 * The names one attribute rule covers.
 * @see specs/lwql/restricted-attributes.feature
 */
import { describe, expect, it } from "vitest";

import { attributePatternsCovered } from "../trace-attribute-coverage.ts";

const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

const covered = (pattern: string) =>
  attributePatternsCovered({
    pattern,
    compile: (source) => new RegExp(`^${source.split("*").map(escaped).join(".*")}$`),
  });

describe("attributePatternsCovered", () => {
  /** @scenario "A rule on one spelling of an attribute covers the others" */
  it("spells a metadata key under each record it is stored in", () => {
    expect(covered("metadata.team")).toEqual([
      "metadata.team",
      "langwatch.metadata.team",
      "ai.telemetry.metadata.team",
    ]);
    expect(covered("langwatch.metadata.team")).toContain("metadata.team");
  });

  /** @scenario "A rule on one spelling of an attribute covers the others" */
  it("covers every name a trace's user, conversation, customer and labels are stored under", () => {
    expect(covered("metadata.user_id")).toEqual(
      expect.arrayContaining(["langwatch.user_id", "langwatch.user.id", "user.id"]),
    );
    expect(covered("langwatch.thread_id")).toContain("gen_ai.conversation.id");
    expect(covered("customer_id")).toEqual(["customer_id"]);
    expect(covered("tag.tags")).toContain("langwatch.labels");
  });

  it("covers a copy of the attribute, and not what the attribute is copied from", () => {
    expect(covered("gen_ai.request.model")).toContain("metadata.model");
    expect(covered("metadata.model")).not.toContain("gen_ai.request.model");
  });

  it("adds nothing to a pattern no other name belongs to, or that matches every name", () => {
    expect(covered("acme.payroll.*")).toEqual(["acme.payroll.*"]);
    expect(covered("*")).toEqual(["*"]);
  });
});
