/**
 * Filters, groupings and listed values under a rule on the attribute they read.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import {
  refuseRestrictedConversation,
  refuseRestrictedFilters,
  refusingWhileUnreadable,
  restrictedFieldMatcher,
  shownEventName,
  visibleCustomersAndLabels,
  visibleEventRollups,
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
    [{ filters: { "metadata.key": ["salary_band"] } }, "metadata.salary_band"],
    [{ filters: { "metadata.value": { salary_band: ["A"] } } }, "metadata.salary_band"],
    [{ filters: { "metadata.value": { salary_band: ["A"] } } }, "langwatch.metadata.*"],
    [{ filters: { "events.event_details.key": { review: ["note"] } } }, "event.type"],
    [{ filters: { "events.metrics.value": { review: { score: ["1", "2"] } } } }, "event.type"],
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
    expect(["event", "feedback"].every(restrictedFieldMatcher(hiding("event.type")))).toBe(true);
  });
});

describe("given privacy rules that cannot be read", () => {
  const unread = { ...hiding("*"), policyUnresolved: true };

  /** @scenario "A read refused by privacy rules that cannot be read may be retried" */
  it("refuses for now, without naming a rule", () => {
    const UNAVAILABLE = { code: "data_privacy_rules_unavailable", httpStatus: 503 };
    const query = { filters: { "metadata.user_id": ["user-1"] } };

    expect(refusal(() => refuseRestrictedFilters({ query, protections: unread }))).toMatchObject(
      UNAVAILABLE,
    );
    expect(refusal(() => refuseRestrictedConversation(unread))).toMatchObject(UNAVAILABLE);
  });

  /** @scenario "A read refused by privacy rules that cannot be read may be retried" */
  it("refuses a search by a field read from an attribute, and matches no other name", () => {
    const matcherFor = (protections: Parameters<typeof restrictedFieldMatcher>[0]) =>
      refusingWhileUnreadable({ isHidden: restrictedFieldMatcher(protections), protections });

    expect(refusal(() => matcherFor(unread)("user"))).toMatchObject({
      code: "data_privacy_rules_unavailable",
      httpStatus: 503,
    });
    expect(matcherFor(unread)("status")).toBe(false);
    expect(matcherFor(hiding("langwatch.user_id"))("user")).toBe(true);
  });
});

describe("given a rule on the type a tracked event is named by", () => {
  const protections = hiding("event.type");

  /** @scenario "A tracked event's name is hidden by a rule on its type" */
  it("hides the name taken from the type, and keeps any other", () => {
    const attributes = { "event.type": "refund_asked" };

    expect(shownEventName({ name: "refund_asked", attributes, protections })).toBe(
      "[REDACTED] (visible to Admins)",
    );
    expect(shownEventName({ name: "exception", attributes, protections })).toBe("exception");
    expect(shownEventName({ name: "refund_asked", attributes, protections: {} })).toBe(
      "refund_asked",
    );
  });

  /** @scenario "A tracked event's name is hidden by a rule on its type" */
  it("counts a trace's events without naming them", () => {
    const rollups = {
      "trace-1": {
        totalCount: 3,
        distinctCount: 2,
        names: [{ name: "refund_asked", count: 2, firstTimestamp: 1 }],
      },
    };

    expect(visibleEventRollups({ rollups, protections })).toEqual({
      "trace-1": { totalCount: 3, distinctCount: 0, names: [] },
    });
    expect(visibleEventRollups({ rollups, protections: hiding("acme.*") })).toBe(rollups);
  });
});
