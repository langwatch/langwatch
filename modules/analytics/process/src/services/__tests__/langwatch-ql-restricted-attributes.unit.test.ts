/**
 * What the validator and the schema answer a caller with restricted attributes, on the real
 * catalogue.
 * @see specs/lwql/restricted-attributes.feature
 */
import {
  findLangWatchQLMissingGates,
  type LangWatchQLProtections,
  type LangWatchQLViolation,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const service = LangWatchQLService.create({
  runTelemetry: TEST_RUN_TELEMETRY,
  placement: ADMIT_EVERY_PLACEMENT,
  executor: null,
  database: "analytics",
});

const UNRESTRICTED: LangWatchQLProtections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: true } },
  catalogue: EVERY_CATALOGUE_PERMISSION,
};
const hiding = (...hiddenAttributes: string[]): LangWatchQLProtections => ({
  ...UNRESTRICTED,
  hiddenAttributes,
});

/** The violations the policy refuses a statement with; empty when it admits it. */
function refusalOf(
  sql: string,
  protections: LangWatchQLProtections,
): readonly LangWatchQLViolation[] {
  try {
    service.validate({ projectId: "project-1", protections, sql, isInstantEvalsEnabled: true });
    return [];
  } catch (error) {
    if (!HandledError.isHandled(error) || error.code !== "lwql_not_permitted") throw error;
    return (error.meta as { violations: readonly LangWatchQLViolation[] }).violations;
  }
}

const isAvailable = (view: string, column: string, protections: LangWatchQLProtections) =>
  service
    .describeSchema({ protections })
    .views.find(({ name }) => name === view)
    ?.columns.find(({ name }) => name === column)?.available;

describe("given a caller an attribute is restricted from", () => {
  describe("when they name a column that stores a record's attributes as one text", () => {
    /** @scenario "A column holding whole attribute records is refused to a caller with restricted attributes" */
    it.each([
      "SELECT AttributesFlatJson FROM logs",
      "SELECT CanonicalPayload FROM metric_points",
      "SELECT EventPayload FROM legacy_event_log",
      "SELECT CapturedInputs FROM evaluations",
      "SELECT Patch FROM trace_edit_overlays",
    ])("refuses %s for the attributes they are missing", (sql) => {
      expect(findLangWatchQLMissingGates(refusalOf(sql, hiding("acme.*")))).toEqual(["attributes"]);
      expect(refusalOf(sql, UNRESTRICTED)).toEqual([]);
    });

    /** @scenario "A column holding whole attribute records is refused to a caller with restricted attributes" */
    it("lists the column as unavailable, and refuses a wildcard", () => {
      expect(isAvailable("logs", "AttributesFlatJson", hiding("acme.*"))).toBe(false);
      expect(isAvailable("logs", "AttributesFlatJson", UNRESTRICTED)).toBe(true);
      expect(isAvailable("traces", "Attributes", hiding("acme.*"))).toBe(true);
      expect(refusalOf("SELECT * FROM traces", hiding("acme.*"))).not.toEqual([]);
      expect(refusalOf("SELECT * FROM traces", UNRESTRICTED)).toEqual([]);
    });
  });

  describe("when they name a column copied from one attribute", () => {
    /** @scenario "A column copied from a restricted attribute is refused" */
    it("refuses the copy of the restricted attribute alone", () => {
      const team = "SELECT MetadataTeam FROM trace_metrics";
      const flow = "SELECT MetadataFlow FROM trace_metrics";

      expect(refusalOf(team, hiding("metadata.team")).map(({ code }) => code)).toEqual([
        "GATED_COLUMN",
      ]);
      expect(refusalOf(flow, hiding("metadata.team"))).toEqual([]);
      expect(refusalOf(flow, hiding("metadata.*"))).not.toEqual([]);
    });

    /** @scenario "A column copied from a restricted attribute is refused" */
    it.each([
      ["SELECT UserId FROM trace_metrics", "langwatch.user.id"],
      ["SELECT CustomerId FROM trace_metrics", "langwatch.customer.id"],
      ["SELECT ConversationId FROM conversations", "langwatch.thread_id"],
      ["SELECT ThreadId FROM judgments", "session.id"],
      ["SELECT Labels FROM trace_metrics", "tag.tags"],
      ["SELECT ServiceName FROM spans", "service.name"],
      ["SELECT EndUserId FROM gateway_request_spend", "user.id"],
      ["SELECT Models FROM traces", "gen_ai.request.model"],
    ])("refuses %s under a rule on %s, a name the copy is filled from", (sql, attribute) => {
      expect(findLangWatchQLMissingGates(refusalOf(sql, hiding(attribute)))).toEqual([
        "attributes",
      ]);
      expect(refusalOf(sql, hiding("acme.*"))).toEqual([]);
    });
  });
});
