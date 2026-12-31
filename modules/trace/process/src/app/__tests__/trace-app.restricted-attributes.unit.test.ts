/**
 * The searches, lists and filter values of the real `TraceModule`, read by a viewer some
 * attributes are restricted from.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TraceAppDependencies, TracesListReader } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const authorization = ownProof({ projectId: PROJECT_ID });
const WINDOW = { projectId: PROJECT_ID, startDate: 1_000, endDate: 2_000 };
const WITHHELD = { code: "trace_attribute_values_withheld", httpStatus: 403 };

const hiding = (...patterns: string[]): Protections => ({
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
});

/** A reader a refused call never reaches throws by name; these are the ones an answer needs. */
function appFor(protections: Protections) {
  return createTraceAppHarness({
    protections: createApiFixture<TraceViewerProtectionService>({
      resolve: async () => protections,
    }),
    traces: {
      read: createApiFixture<TraceAppDependencies["traces"]["read"]>(
        {
          getTopicCounts: async () => ({ topicCounts: [], subtopicCounts: [] }),
          getCustomersAndLabels: async () => ({ customers: ["acme"], labels: ["beta"] }),
          getDistinctFieldNames: async () => ({
            spanNames: [],
            metadataKeys: [
              { key: "acme.plan", label: "acme.plan" },
              { key: "region", label: "region" },
            ],
            evaluationNames: [],
          }),
        },
        "read",
      ),
      list: createApiFixture<TracesListReader>({ getSuggestions: async () => ["user-1"] }, "list"),
      spans: createApiFixture<NonNullable<TraceAppDependencies["traces"]["spans"]>>(
        {
          getTraceEventRollupsByTraceIds: async () => ({
            "trace-1": {
              names: [{ name: "refund_asked", count: 2, firstTimestamp: 1 }],
              totalCount: 2,
              distinctCount: 1,
            },
          }),
        },
        "spans",
      ),
    },
  });
}

describe("given a rule on the user id", () => {
  const protections = hiding("langwatch.user_id");
  const filters = { "metadata.user_id": ["user-1"] };

  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it("refuses a search, its topic counts and its customers when narrowed by the user", async () => {
    const app = appFor(protections);
    const query = { ...WINDOW, filters };

    await expect(app.listTraces({ query, protections })).rejects.toMatchObject(WITHHELD);
    await expect(app.readTopicCounts({ ...query, authorization })).rejects.toMatchObject(WITHHELD);
    await expect(app.readCustomersAndLabels({ ...query, authorization })).rejects.toMatchObject(
      WITHHELD,
    );
  });

  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it("answers the counts of a search that does not name it", async () => {
    await expect(
      appFor(protections).readTopicCounts({ ...WINDOW, filters: {}, authorization }),
    ).resolves.toEqual({ topicCounts: [], subtopicCounts: [] });
  });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("suggests no user, and still suggests by another field", async () => {
    const suggest = (field: string) =>
      appFor(protections).readSuggestions({ authorization, protections, field, prefix: "u" });

    await expect(suggest("user")).resolves.toEqual([]);
    await expect(suggest("customer")).resolves.toEqual(["user-1"]);
  });
});

describe("given a search written in the filter bar", () => {
  const sqlUnder = (query: string, protections: Protections) =>
    createTraceAppHarness().translateTraceFilter({
      query,
      tenantId: PROJECT_ID,
      timeRange: { from: 1_000, to: 2_000 },
      protections,
    })?.sql;
  const unread = { ...hiding("*"), policyUnresolved: true };

  /** @scenario "A read refused by privacy rules that cannot be read may be retried" */
  it.each(["user:user-1", "-user:user-1", "trace.attribute.acme.plan:gold"])(
    "refuses %s for now while the rules cannot be read",
    (query) => {
      expect(() => sqlUnder(query, unread)).toThrowError(
        expect.objectContaining({ code: "data_privacy_rules_unavailable", httpStatus: 503 }),
      );
    },
  );

  /** @scenario "A filter on a field read from a restricted attribute matches nothing" */
  it("matches nothing under a rule that was read", () => {
    expect(sqlUnder("user:user-1", hiding("langwatch.user_id"))).toContain("0 = 1");
    expect(sqlUnder("user:user-1", hiding("acme.*"))).not.toContain("0 = 1");
    expect(sqlUnder("has:feedback", hiding("event.type"))).toContain("0 = 1");
    expect(sqlUnder("has:feedback", hiding("acme.*"))).not.toContain("0 = 1");
  });

  /** @scenario "A filter on a field read from a restricted attribute matches nothing" */
  it("matches nothing on an attribute whose JSON holds the restricted key", () => {
    const onProfile = "trace.attribute.profile:x";

    expect(sqlUnder(onProfile, hiding("profile.age"))).toContain("0 = 1");
    expect(sqlUnder(onProfile, hiding("profiles.age"))).not.toContain("0 = 1");
  });
});

describe("given a rule on the conversation id", () => {
  const protections = hiding("gen_ai.conversation.id");

  /** @scenario "Conversations are not listed when their id is restricted" */
  it("refuses the list of conversations and the traces of one", async () => {
    const app = appFor(protections);

    await expect(
      app.readThreadTraces({ projectId: PROJECT_ID, threadId: "thread-1", protections }),
    ).rejects.toMatchObject(WITHHELD);
    await expect(
      app.readThreadsTraces({
        projectId: PROJECT_ID,
        threadIds: ["thread-1"],
        protections,
        isViewerRead: true,
      }),
    ).rejects.toMatchObject(WITHHELD);
    await expect(
      app.readSessionGroups({
        projectId: PROJECT_ID,
        timeRange: { from: 1_000, to: 2_000 },
        sort: { columnId: "time", direction: "desc" },
        pageSize: 10,
        protections,
        authorization,
      }),
    ).rejects.toMatchObject(WITHHELD);
  });
});

describe("given a rule on the type of an event", () => {
  /** @scenario "A tracked event's name is hidden by a rule on its type" */
  it("counts the events of a listed trace without naming them", async () => {
    const eventsUnder = (...patterns: string[]) =>
      appFor(hiding(...patterns)).readTraceEventRollups({
        authorization,
        projectId: PROJECT_ID,
        viewerUserId: "viewer-1",
        traceIds: ["trace-1"],
        timeRange: { from: 1_000, to: 2_000 },
      });

    await expect(eventsUnder("event.type")).resolves.toEqual({
      "trace-1": { names: [], totalCount: 2, distinctCount: 0 },
    });
    await expect(eventsUnder("acme.*")).resolves.toMatchObject({
      "trace-1": { names: [{ name: "refund_asked", count: 2, firstTimestamp: 1 }] },
    });
  });
});

describe("given a rule on the customer id and a metadata key", () => {
  const app = appFor(hiding("langwatch.customer_id", "acme.*"));

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("offers the labels and the other keys only", async () => {
    await expect(
      app.readCustomersAndLabels({ ...WINDOW, filters: {}, authorization }),
    ).resolves.toEqual({ customers: [], labels: ["beta"] });
    await expect(app.readFieldNames({ ...WINDOW, authorization })).resolves.toMatchObject({
      metadataKeys: [{ key: "region", label: "region" }],
    });
  });
});
