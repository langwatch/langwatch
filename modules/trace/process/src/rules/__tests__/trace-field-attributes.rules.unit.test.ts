/**
 * Filters, groupings and listed values under a rule on the attribute they read.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import {
  refuseRestrictedConversation,
  refuseRestrictedFilters,
  restrictedFieldMatcher,
  visibleCustomersAndLabels,
  visibleFieldNames,
} from "../trace-field-attributes.rules.ts";

const hiding = (...patterns: string[]) => ({
  hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
});
const refusal = (read: () => void): unknown => {
  try {
    read();
    return "answered";
  } catch (error) {
    return error;
  }
};
const WITHHELD = { code: "trace_attribute_values_withheld", httpStatus: 403 };

describe("given a search narrowed by a field read from an attribute", () => {
  const ask = (query: { filters?: unknown; groupBy?: string }, ...patterns: string[]) =>
    refusal(() => refuseRestrictedFilters({ query, protections: hiding(...patterns) }));

  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it.each([
    [{ filters: { "metadata.user_id": ["user-1"] } }, "langwatch.user_id"],
    [{ filters: { "metadata.labels": ["beta"] } }, "langwatch.labels"],
    [{ filters: { "spans.model": ["model-1"] } }, "metadata.*"],
    [{ filters: { "metadata.key": ["acme·plan"] } }, "acme.plan"],
    [{ filters: { "metadata.value": { acme·plan: ["gold"] } } }, "acme.*"],
    [{ filters: { "metadata.value": { profile: ['{"age":42}'] } } }, "profile.age"],
    [{ groupBy: "user_id" }, "langwatch.user_id"],
    [{ groupBy: "thread_id" }, "gen_ai.conversation.id"],
  ])("refuses %j under a rule on %s", (query, pattern) => {
    expect(ask(query, pattern)).toMatchObject(WITHHELD);
  });

  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it("answers a search that names no restricted attribute", () => {
    const query = {
      filters: { "metadata.user_id": ["user-1"], "metadata.labels": [] },
      groupBy: "thread_id",
    };

    expect(ask(query, "langwatch.labels", "acme.*")).toBe("answered");
    expect(ask(query)).toBe("answered");
    expect(refusal(() => refuseRestrictedFilters({ query, protections: undefined }))).toBe(
      "answered",
    );
  });
});

describe("given a search by a prompt's version", () => {
  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it("follows a rule on the version number, and one on the prompt's handle", () => {
    const isRestricted = restrictedFieldMatcher(hiding("langwatch.prompt.version.number"));

    expect(isRestricted("promptVersion")).toBe(true);
    expect(isRestricted("lastUsedPrompt")).toBe(false);
    expect(restrictedFieldMatcher(hiding("langwatch.prompt.handle"))("lastUsedPrompt")).toBe(true);
  });
});

describe("given a read that finds or lists traces by their conversation", () => {
  /** @scenario "Conversations are not listed when their id is restricted" */
  it("is refused only under a rule on the conversation id", () => {
    const ask = (...patterns: string[]) =>
      refusal(() => refuseRestrictedConversation(hiding(...patterns)));

    expect(ask("gen_ai.conversation.id")).toMatchObject(WITHHELD);
    expect(ask("gen_ai.*")).toMatchObject(WITHHELD);
    expect(ask("langwatch.user_id")).toBe("answered");
  });
});

describe("given the values and names the filters offer", () => {
  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("leaves out the restricted customers and labels, and keeps the others", () => {
    const result = { customers: ["acme"], labels: ["beta"] };

    expect(
      visibleCustomersAndLabels({ result, protections: hiding("langwatch.customer_id") }),
    ).toEqual({ customers: [], labels: ["beta"] });
    expect(visibleCustomersAndLabels({ result, protections: hiding("langwatch.labels") })).toEqual({
      customers: ["acme"],
      labels: [],
    });
    expect(visibleCustomersAndLabels({ result, protections: {} })).toEqual(result);
  });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("leaves out the restricted metadata keys", () => {
    const result = {
      spanNames: [],
      metadataKeys: [
        { key: "acme.plan", label: "acme.plan" },
        { key: "region", label: "region" },
      ],
      evaluationNames: [],
    };

    expect(visibleFieldNames({ result, protections: hiding("acme.*") }).metadataKeys).toEqual([
      { key: "region", label: "region" },
    ]);
  });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("knows each search field by the attribute it is read from", () => {
    const isRestricted = restrictedFieldMatcher(hiding("langwatch.user_id", "metadata.model"));

    expect(["user", "model", "customer", "status"].filter(isRestricted)).toEqual(["user", "model"]);
  });
});
