/**
 * The fields of a trace that are copied out of one attribute, under a rule on that attribute.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  CONTENT_KEY_CATALOG,
  PRIVACY_DROPPED_MARKER_ATTR,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { redactV2Content, type TraceContentPrivacy } from "../trace-read-mappers.rules.ts";

const contentPrivacy: TraceContentPrivacy = {
  contentKeyCatalog: CONTENT_KEY_CATALOG,
  droppedMarkerAttribute: PRIVACY_DROPPED_MARKER_ATTR,
  piiIncompleteMarkerAttribute: PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
  getResolvedPolicyForProject: () => {
    throw new Error("the resolved data-privacy policy is not read by these cases");
  },
};

const header = {
  traceId: "trace-1",
  conversationId: "conversation-1",
  userId: "user-1",
  serviceName: "checkout",
  models: ["model-1"],
  attributes: { "langwatch.user_id": "user-1" },
};
const readHiding = (...patterns: string[]) =>
  redactV2Content(
    header,
    {
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
    },
    contentPrivacy,
  );

describe("given a rule on the attribute a trace's own field is copied from", () => {
  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves the field out for a viewer outside the audience, and keeps the others", () => {
    expect(readHiding("langwatch.user_id")).toMatchObject({
      userId: null,
      conversationId: "conversation-1",
      serviceName: "checkout",
      models: ["model-1"],
    });
    expect(readHiding("gen_ai.conversation.id", "service.*", "metadata.model")).toMatchObject({
      userId: "user-1",
      conversationId: null,
      serviceName: "",
      models: [],
    });
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("shows every field to a viewer with nothing hidden", () => {
    expect(readHiding()).toMatchObject(header);
  });
});
