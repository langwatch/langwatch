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
      "ai.settings.context.team",
    ]);
    expect(covered("langwatch.metadata.team")).toContain("metadata.team");
  });

  /** @scenario "A rule on one spelling of an attribute covers the others" */
  it("spells a metadata key and a trace's thread as AI SDK 7 runtime context", () => {
    expect(covered("metadata.tenant")).toContain("ai.settings.context.tenant");
    expect(covered("ai.settings.context.tenant")).toContain("metadata.tenant");
    expect(covered("gen_ai.conversation.id")).toContain("ai.settings.context.thread_id");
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

  /** @scenario "A rule on one spelling of an attribute covers the others" */
  it("covers a metadata key by a wildcard that reaches into one of its records", () => {
    const covers = (pattern: string, name: string) =>
      covered(pattern).some((other) => new RegExp(`^${other.replaceAll("*", ".*")}$`).test(name));

    for (const pattern of ["langwatch.*", "langwatch.meta*", "ai.*.metadata.team", "metadata.*"]) {
      expect(covers(pattern, "metadata.team")).toBe(true);
      expect(covers(pattern, "langwatch.metadata.team")).toBe(true);
    }
    expect(covers("langwatch.*.team", "metadata.team")).toBe(true);
    expect(covers("langwatch.*.team", "metadata.channel")).toBe(false);
    expect(covers("langwatch.labels*", "metadata.channel")).toBe(false);
  });

  /** @scenario "A rule on one spelling of an attribute covers the others" */
  it("spells the other names of a trace's user under each metadata record", () => {
    expect(covered("user.id")).toEqual(
      expect.arrayContaining([
        "metadata.user_id",
        "langwatch.metadata.user_id",
        "ai.telemetry.metadata.user_id",
      ]),
    );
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
